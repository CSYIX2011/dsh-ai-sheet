// 统一错误：code 会写进工具错误消息，让模型能判断「这次调用到底改没改数据」。
// 约定：任何修改类操作失败时都必须保证状态未变；消息里会注明状态。

export const STATE = {
  UNCHANGED: '未变更（本次调用没有写入）',
  TXN_ABORTED: '事务已作废，未提交任何改动',
  ROLLED_BACK: '整批已回滚，未提交任何改动'
};

export function codedError(code, message, extra = {}) {
  const error = new Error(message);
  error.code = code;
  Object.assign(error, extra);
  return error;
}

export function revConflict(expected, current, sheetId) {
  const where = sheetId === undefined || sheetId === null ? '' : `（表格 id=${sheetId}）`;
  return codedError('REV_CONFLICT', `版本冲突：期望 rev=${expected}，当前 rev=${current}${where}`, {
    status: 409,
    expectedRev: expected,
    currentRev: current,
    sheetId
  });
}

export function notFound(what, extra = {}) {
  return codedError('NOT_FOUND', `${what}不存在`, { status: 404, ...extra });
}
