import type { RoomScopeSpec } from './roomScope.ts';

/**
 * 差异视图边界（C5）。外部差异数据尚未接入，提供方由正式接口到位后注入。
 * 两个投影都显式挑字段，禁止把原始记录 spread 到响应体。
 */

export type DiffStatus = 'pending' | 'acknowledged' | 'closed';

export type DiffRecord = {
  diffId: string;
  roomNo: string;
  occurredAt: string;
  status: DiffStatus;
  cardNumber: string;
  credentialType: string;
  issuanceCorrespondence: string;
  differenceType: string;
  sourceRecordRef: string;
  /** 二级默认仅展示工号；姓名不进入本视图。 */
  staffNo: string | null;
};

export interface DiffDataProvider {
  /** roomScope 为 null 表示不限房；实现应在数据源查询侧应用此范围。 */
  listByHotel(hotelId: number, roomScope: RoomScopeSpec | null): Promise<readonly DiffRecord[]>;
  findById(hotelId: number, diffId: string, roomScope: RoomScopeSpec | null): Promise<DiffRecord | null>;
}

export type Level1DiffTip = {
  status: DiffStatus;
  prompt: '某房存在待核差异，请转主管';
};

export type Level2DiffDetail = {
  diffId: string;
  roomNo: string;
  occurredAt: string;
  cardNumber: string;
  credentialType: string;
  issuanceCorrespondence: string;
  differenceType: string;
  sourceRecordRef: string;
  staffNo: string | null;
};

export function toLevel1Tip(record: DiffRecord): Level1DiffTip {
  return {
    status: record.status,
    prompt: '某房存在待核差异，请转主管',
  };
}

export function toLevel2Detail(record: DiffRecord): Level2DiffDetail {
  return {
    diffId: record.diffId,
    roomNo: record.roomNo,
    occurredAt: record.occurredAt,
    cardNumber: record.cardNumber,
    credentialType: record.credentialType,
    issuanceCorrespondence: record.issuanceCorrespondence,
    differenceType: record.differenceType,
    sourceRecordRef: record.sourceRecordRef,
    staffNo: record.staffNo,
  };
}


