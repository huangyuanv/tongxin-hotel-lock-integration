/**
 * 新密码策略（C3 补强：「强制首次改密」需要的判定规则）。
 *
 * 基线**没有**规定密码策略（已全文检索：无「初始密码 / 密码策略 / 长度」条款），
 * 因此这里全部是**临时下限**，需酒店确认后通过环境变量调整（Q10）。
 * 之所以还是要有一份：没有下限的「强制改密」等于让人把 123456 换个更短的。
 *
 * 只做**能明确判定对错**的规则，不做「必须含大小写+符号+数字」这类复杂度规则：
 *   - 复杂度规则会把用户推向 `Password1!` 这种可预测形态，收益低；
 *   - 真正的防线是长度 + 不复用 + 强哈希（见 passwordHash.ts）。
 * 若酒店后续要求复杂度，加在这里，调用方不用改。
 */

export type PasswordPolicyConfig = {
  /** 最小长度（临时值，待酒店确认） */
  minLength: number;
  /**
   * 最大长度。必须有上限：scrypt 是对输入整体计算，
   * 允许 1 MB 的「密码」等于给了对方一个廉价的 CPU 消耗手段。
   */
  maxLength: number;
};

export const DEFAULT_PASSWORD_POLICY: PasswordPolicyConfig = {
  minLength: 8,
  maxLength: 128,
};

/** 违规类型。进审计用 code 而不是提示语，便于统计 */
export type PasswordViolation =
  | 'blank'
  | 'too_short'
  | 'too_long'
  | 'same_as_current'
  | 'contains_staff_no'
  | 'single_repeated_char'
  | 'common_password';

export type PasswordCheck =
  | { ok: true }
  | { ok: false; violation: PasswordViolation; message: string };

/**
 * 常见弱口令（小样本，不追求覆盖全面）。
 *
 * 刻意只放几十条：这说明「基本盘」被挡住了，不是一份合格的字典。
 * 真正需要强度保证时应该接入酒店统一的密码策略或改用二次验证。
 */
const COMMON_PASSWORDS = new Set([
  'password', 'password1', 'password123', 'passw0rd', '12345678', '123456789',
  '1234567890', '11111111', '00000000', '88888888', '66666666', 'abc12345',
  'qwertyui', 'qwerty123', 'iloveyou', 'admin123', 'administrator', 'hotel123',
  'hotel2024', 'hotel2025', 'hotel2026', 'lock1234', 'a1234567', 'abcd1234',
  '1qaz2wsx', 'zxcvbnm1', 'woaini123', 'zhang123', 'wang1234', 'test1234',
]);

export function checkNewPassword(
  input: {
    newPassword: string;
    /** 当前密码，用于禁止「改了个寂寞」；首次改密时也要传（就是初始密码） */
    currentPassword?: string;
    /** 工号：禁止把工号当密码 */
    staffNo?: string;
  },
  cfg: PasswordPolicyConfig = DEFAULT_PASSWORD_POLICY,
): PasswordCheck {
  const pwd = input.newPassword;

  if (pwd.trim() === '') {
    return { ok: false, violation: 'blank', message: '新密码不能为空' };
  }
  if (pwd.length < cfg.minLength) {
    return {
      ok: false,
      violation: 'too_short',
      message: `新密码至少 ${cfg.minLength} 位（当前 ${pwd.length} 位；该下限为临时值，待酒店确认）`,
    };
  }
  if (pwd.length > cfg.maxLength) {
    return {
      ok: false,
      violation: 'too_long',
      message: `新密码不得超过 ${cfg.maxLength} 位`,
    };
  }
  if (input.currentPassword !== undefined && pwd === input.currentPassword) {
    return { ok: false, violation: 'same_as_current', message: '新密码不能与当前密码相同' };
  }
  if (isSingleRepeatedChar(pwd)) {
    return {
      ok: false,
      violation: 'single_repeated_char',
      message: '新密码不能是同一个字符的重复',
    };
  }
  const staffNo = (input.staffNo ?? '').trim();
  if (staffNo.length >= 3 && pwd.toLowerCase().includes(staffNo.toLowerCase())) {
    return {
      ok: false,
      violation: 'contains_staff_no',
      message: '新密码不能包含工号',
    };
  }
  if (COMMON_PASSWORDS.has(pwd.toLowerCase())) {
    return { ok: false, violation: 'common_password', message: '该密码过于常见，请更换' };
  }
  return { ok: true };
}

function isSingleRepeatedChar(s: string): boolean {
  if (s.length === 0) return false;
  const first = s[0];
  for (let i = 1; i < s.length; i += 1) {
    if (s[i] !== first) return false;
  }
  return true;
}
