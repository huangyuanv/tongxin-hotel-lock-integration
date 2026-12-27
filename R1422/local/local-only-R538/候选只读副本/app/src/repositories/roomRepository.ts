/**
 * 房间只读查询（C2）。
 *
 * 房间范围预览需要拿库内实际房号做比对：只有算术展开、不查库，
 * 会把不存在的房间算进"要改的范围"；这是必须报出的差集，不能静默丢弃。
 *
 * 停用房（disabled）与维修房（out_of_service）**仍然算存在**：
 * 它们在库里是有对象的，只是当前不可用。把"不存在"和"不可用"混为一谈，
 * 会让员工以为房号写错了。
 */

import type { QueryExecutor } from '../db/executor.ts';

export type RoomStatus = 'normal' | 'out_of_service' | 'disabled';

export type RoomRef = {
  roomId: number;
  roomNo: string;
  roomStatus: RoomStatus;
};

const LIST_ROOMS_SQL = `
SELECT
    r.room_id     AS room_id,
    r.room_no     AS room_no,
    r.room_status AS room_status
FROM dbo.room AS r
WHERE r.hotel_id = @hotelId
ORDER BY r.room_no ASC;
`;

function toRoomStatus(raw: unknown): RoomStatus {
  const s = String(raw ?? '');
  if (s === 'normal' || s === 'out_of_service' || s === 'disabled') return s;
  // 未知状态不得当成可用；抛错而不是猜
  throw new Error(`未知房间状态: ${s}`);
}

export class RoomRepository {
  private readonly db: QueryExecutor;

  constructor(db: QueryExecutor) {
    this.db = db;
  }

  async listRoomsByHotel(hotelId: number): Promise<RoomRef[]> {
    if (!Number.isInteger(hotelId) || hotelId <= 0) {
      throw new Error(`hotelId 非法: ${String(hotelId)}`);
    }
    const rows = await this.db.query<Record<string, unknown>>(LIST_ROOMS_SQL, { hotelId });
    return rows.map((row) => ({
      roomId: Number(row['room_id']),
      roomNo: String(row['room_no'] ?? '').trim(),
      roomStatus: toRoomStatus(row['room_status']),
    }));
  }
}
