/**
 * SQL Server 执行器（可选依赖 mssql）。
 *
 * 状态：**未在本机验证** —— 本机无 SQL Server 实例、未安装 mssql 包。
 * 首次接入时执行：npm i mssql
 */

import { createRequire } from 'node:module';
import type { QueryExecutor, SqlParams } from './executor.ts';
import type { DbConfig } from '../config.ts';

type MssqlPool = {
  request(): {
    input(name: string, value: unknown): unknown;
    query(sql: string): Promise<{
      recordset: Record<string, unknown>[];
      rowsAffected?: number[];
    }>;
  };
  close(): Promise<void>;
};

type MssqlModule = {
  ConnectionPool: new (cfg: Record<string, unknown>) => {
    connect(): Promise<MssqlPool>;
  };
};

export class SqlServerExecutor implements QueryExecutor {
  private pool: MssqlPool | null = null;
  private readonly cfg: DbConfig;

  constructor(cfg: DbConfig) {
    this.cfg = cfg;
  }

  private async getPool(): Promise<MssqlPool> {
    if (this.pool !== null) return this.pool;
    const require = createRequire(import.meta.url);
    let mod: MssqlModule;
    try {
      mod = require('mssql') as MssqlModule;
    } catch {
      throw new Error('未安装可选依赖 mssql，请先执行：npm i mssql');
    }
    const pool = new mod.ConnectionPool({
      server: this.cfg.server,
      database: this.cfg.database,
      user: this.cfg.user,
      password: this.cfg.password,
      options: {
        encrypt: this.cfg.encrypt,
        trustServerCertificate: this.cfg.trustServerCertificate,
      },
    });
    this.pool = await pool.connect();
    return this.pool;
  }

  async query<T = Record<string, unknown>>(sql: string, params: SqlParams = {}): Promise<T[]> {
    const pool = await this.getPool();
    const request = pool.request();
    for (const [name, value] of Object.entries(params)) {
      request.input(name, value);
    }
    const result = await request.query(sql);
    return result.recordset as T[];
  }

  async execute(sql: string): Promise<void> {
    const pool = await this.getPool();
    await pool.request().query(sql);
  }

  async run(sql: string, params: SqlParams = {}): Promise<number> {
    const pool = await this.getPool();
    const request = pool.request();
    for (const [name, value] of Object.entries(params)) {
      request.input(name, value);
    }
    const result = await request.query(sql);
    return result.rowsAffected?.[0] ?? 0;
  }

  async close(): Promise<void> {
    if (this.pool !== null) await this.pool.close();
  }
}
