/**
 * 设备台账查询仓储（C1）。
 *
 * 依据：2026-10-25 基线 §2.1
 *   - 显示设备编号、房间绑定、固件版本、最后维护时间、蓝牙连接状态（五个字段缺一不可）
 *   - 记录安装、换锁、维修、报废历史（四类）
 *
 * 两条硬约束：
 *   1) 蓝牙状态取不到就是 unknown，不得用假值填充。
 *   2) 设备历史按设备归集，房间快照独立保存；房间解绑/删除后历史仍可按设备追溯。
 */

import type { QueryExecutor } from '../db/executor.ts';

export type BleStatus = 'connected' | 'disconnected' | 'unknown';

export type DeviceListItem = {
  deviceId: number;
  deviceNo: string;
  roomId: number | null;
  roomNo: string | null;
  floorName: string | null;
  buildingName: string | null;
  firmwareVersion: string | null;
  lastMaintainAt: string | null;
  bleStatus: BleStatus;
};

export type DeviceHistoryEventType = 'install' | 'swap' | 'repair' | 'scrap';

export type DeviceHistoryItem = {
  historyId: number;
  eventType: DeviceHistoryEventType;
  occurredAt: string;
  operator: string;
  roomIdSnapshot: number | null;
  roomLabelSnapshot: string | null;
  note: string | null;
};

const DEVICE_LIST_SQL = `
SELECT
    d.device_id          AS device_id,
    d.device_no          AS device_no,
    d.room_id            AS room_id,
    r.room_no            AS room_no,
    f.floor_name         AS floor_name,
    b.building_name      AS building_name,
    d.firmware_version   AS firmware_version,
    d.last_maintain_at   AS last_maintain_at,
    d.ble_status         AS ble_status
FROM dbo.device AS d
LEFT JOIN dbo.room     AS r ON r.room_id     = d.room_id AND r.hotel_id = d.hotel_id
LEFT JOIN dbo.floor    AS f ON f.floor_id    = r.floor_id AND f.hotel_id = r.hotel_id
LEFT JOIN dbo.building AS b ON b.building_id = f.building_id AND b.hotel_id = f.hotel_id
WHERE d.hotel_id = @hotelId
ORDER BY d.device_no ASC;
`;

/**
 * 设备历史查询（C3 起带租户校验）。
 *
 * 为什么用 device LEFT JOIN history 而不是只查 history：
 *   只 `WHERE h.device_id = @deviceId` 不校验租户的话，A 店员工拿到 B 店 deviceId
 *   就能把对方设备的历史（含维护人、房间、备注）读走。
 *   现在以 device 为主表并带 `d.hotel_id = @hotelId`：
 *     - 设备不存在或不属于本店 → 返回 0 行 → 调用方给 404
 *     - 设备属于本店但没有历史 → 返回 1 行、history_id 为 NULL → 调用方给空数组
 *   两者必须区分：前者是「不许看」，后者是「看得到但目前没有」。
 */
const DEVICE_HISTORY_SQL = `
SELECT
    h.history_id          AS history_id,
    h.event_type          AS event_type,
    h.occurred_at         AS occurred_at,
    h.operator            AS operator,
    h.room_id_snapshot    AS room_id_snapshot,
    h.room_label_snapshot AS room_label_snapshot,
    h.note                AS note
FROM dbo.device AS d
LEFT JOIN dbo.device_history AS h ON h.device_id = d.device_id
WHERE d.device_id = @deviceId AND d.hotel_id = @hotelId
ORDER BY h.occurred_at DESC, h.history_id DESC;
`;

function normalizeBleStatus(raw: unknown): BleStatus {
  if (raw === 'connected' || raw === 'disconnected') return raw;
  // 取不到、为空、或非约定值：一律显示未知，绝不猜测
  return 'unknown';
}

function toIsoOrNull(raw: unknown): string | null {
  if (raw === null || raw === undefined) return null;
  if (raw instanceof Date) return raw.toISOString();
  const s = String(raw);
  return s.trim() === '' ? null : s;
}

function toStringOrNull(raw: unknown): string | null {
  if (raw === null || raw === undefined) return null;
  const s = String(raw);
  return s.trim() === '' ? null : s;
}

function toNumberOrNull(raw: unknown): number | null {
  if (raw === null || raw === undefined) return null;
  const n = Number(raw);
  return Number.isFinite(n) ? n : null;
}

const EVENT_TYPES: readonly DeviceHistoryEventType[] = ['install', 'swap', 'repair', 'scrap'];

function normalizeEventType(raw: unknown): DeviceHistoryEventType {
  const s = String(raw ?? '');
  for (const t of EVENT_TYPES) {
    if (t === s) return t;
  }
  throw new Error(`未知的设备历史事件类型: ${s}`);
}

export class DeviceRepository {
  private readonly db: QueryExecutor;

  constructor(db: QueryExecutor) {
    this.db = db;
  }

  /** 按酒店取设备列表（一屏五字段） */
  async listDevicesByHotel(hotelId: number): Promise<DeviceListItem[]> {
    if (!Number.isInteger(hotelId) || hotelId <= 0) {
      throw new Error(`hotelId 非法: ${String(hotelId)}`);
    }
    const rows = await this.db.query<Record<string, unknown>>(DEVICE_LIST_SQL, { hotelId });
    return rows.map((row) => ({
      deviceId: Number(row['device_id']),
      deviceNo: String(row['device_no']),
      roomId: toNumberOrNull(row['room_id']),
      roomNo: toStringOrNull(row['room_no']),
      floorName: toStringOrNull(row['floor_name']),
      buildingName: toStringOrNull(row['building_name']),
      firmwareVersion: toStringOrNull(row['firmware_version']),
      lastMaintainAt: toIsoOrNull(row['last_maintain_at']),
      bleStatus: normalizeBleStatus(row['ble_status']),
    }));
  }

  /**
   * 按设备取全量历史（时间倒序），房间信息取快照。
   *
   * @returns null = 设备不存在或不属于该酒店（调用方应回 404，而不是空列表）
   *          []   = 设备属于该酒店，但目前没有历史记录
   */
  async getDeviceHistory(deviceId: number, hotelId: number): Promise<DeviceHistoryItem[] | null> {
    if (!Number.isInteger(deviceId) || deviceId <= 0) {
      throw new Error(`deviceId 非法: ${String(deviceId)}`);
    }
    if (!Number.isInteger(hotelId) || hotelId <= 0) {
      throw new Error(`hotelId 非法: ${String(hotelId)}`);
    }
    const rows = await this.db.query<Record<string, unknown>>(DEVICE_HISTORY_SQL, {
      deviceId,
      hotelId,
    });
    if (rows.length === 0) return null;

    // 设备存在但无历史：LEFT JOIN 会产出一行全 NULL 的占位行
    const real = rows.filter((row) => row['history_id'] !== null && row['history_id'] !== undefined);
    if (real.length === 0) return [];

    return real.map((row) => ({
      historyId: Number(row['history_id']),
      eventType: normalizeEventType(row['event_type']),
      occurredAt: toIsoOrNull(row['occurred_at']) ?? '',
      operator: String(row['operator'] ?? ''),
      roomIdSnapshot: toNumberOrNull(row['room_id_snapshot']),
      roomLabelSnapshot: toStringOrNull(row['room_label_snapshot']),
      note: toStringOrNull(row['note']),
    }));
  }
}
