// AI 表格 · 预设半。
//
// 只在「AI表格模式」预设里挂载：注册表格读写工具、导入工具，
// 并通过 DSH 的 runtime context / system prompt 注入当前表格与使用规则。
//
// 一致性：每个修改类工具要么完整生效、要么完全不生效；
// 有依赖的多步修改用 apply_sheet_changes 一次原子提交，或 begin/commit 事务包裹。
import {
  opListSheets,
  opListWorksheets,
  opReadCells,
  opSetCells,
  opClearRange,
  opCreateWorksheet,
  opDeleteWorksheet,
  opInsertRows,
  opDeleteRows,
  opInsertColumns,
  opDeleteColumns,
  opCreateSheet,
  opDeleteSheet,
  opImportSpreadsheet,
  opImportDocumentTables,
  getStore
} from './lib/app.js';
import {
  applySheetBatch,
  beginTransaction,
  commitTransaction,
  rollbackTransaction,
  txnOp,
  txnRead,
  assertNoOpenTransaction,
  disposeTransactions
} from './lib/txn.js';
import { STATE } from './lib/errors.js';

export const name = 'ai-sheet-tools';
export const inject = ['tools', 'systemPrompt'];

const META_PROPS = {
  sheet_id: { type: 'integer', description: '表格 ID' },
  sheet_name: { type: 'string', description: '表格名称' },
  updated_at: { type: 'string', description: '最后更新时间' },
  rev: { type: 'integer', description: '版本号（用于乐观并发与页面刷新判断）' },
  txn: { type: 'string', description: '事务 ID（仅事务内出现）' },
  pending: { type: 'boolean', description: '改动暂存在事务中，尚未提交' }
};

function metaSchema(extra = {}, requiredExtra = []) {
  return {
    type: 'object',
    additionalProperties: false,
    properties: { ...META_PROPS, ...extra },
    required: ['sheet_id', 'sheet_name', 'updated_at', 'rev', ...requiredExtra]
  };
}

const SHEET_PARAMS = {
  sheet_id: { type: 'integer', description: '表格 ID；省略表示当前打开的表格' },
  worksheet: { type: 'string', description: '工作表名称；省略表示活动工作表' }
};

const TXN_PARAMS = {
  txn: { type: 'string', description: '事务 ID（begin_sheet_transaction 返回）。提供时修改先暂存，commit 时原子生效' },
  expect_rev: {
    type: 'integer',
    description: '期望的当前版本号。与服务器不一致时拒绝本次修改，表格保持原状（防止覆盖别处的更新）'
  }
};

const CELLS_PARAM = {
  type: 'array',
  description: '要写入的单元格',
  items: {
    type: 'object',
    additionalProperties: false,
    properties: {
      addr: { type: 'string', description: '单元格地址，如 "A1"' },
      value: { type: 'string', description: '写入内容；空字符串表示清除' }
    },
    required: ['addr', 'value']
  }
};

function ok(text) {
  return [{ type: 'text', text }];
}

function renderListSheets(value) {
  const sheets = value && Array.isArray(value.sheets) ? value.sheets : [];
  const prefix = value && value.pending ? '（事务暂存，未提交）\n' : '';
  if (!sheets.length) return ok(prefix + '（还没有任何表格）');
  const lines = sheets.map((s) => {
    const active = value.active && value.active.sheet_id === s.id ? ' · 当前打开' : '';
    return `id=${s.id} 「${s.name}」 ${s.rows} 行 × ${s.cols} 列 · ${s.worksheet_count} 个工作表 · 更新 ${s.updated_at} · rev ${s.rev}${active}`;
  });
  return ok(prefix + '表格列表：\n' + lines.join('\n'));
}

function renderSheetData(value) {
  const cells = value && Array.isArray(value.cells) ? value.cells : [];
  const head = `表格 id=${value.sheet_id}「${value.sheet_name}」· 工作表「${value.worksheet}」` +
    (value.range ? ` · 区域 ${value.range}` : '') +
    ` · 非空单元格 ${value.total} 个` +
    (value.pending ? ' · 事务暂存（未提交）' : '');
  if (!cells.length) return ok(head + '\n（该范围内没有数据）');
  const body = cells.map((c) => `${c.addr}: ${c.value}`).join('\n');
  const tail = value.truncated ? `\n…（已返回前 ${value.returned} 个，可用 range 缩小范围或提高 max_cells）` : '';
  return ok(head + '\n' + body + tail);
}

function renderImportSpreadsheet(value) {
  const ws = (value.worksheets || [])
    .map((w) => {
      const rows = w.source_rows !== undefined ? w.source_rows : w.rows;
      const cols = w.source_cols !== undefined ? w.source_cols : w.cols;
      return `「${w.name}」来源 ${rows} 行 × ${cols} 列${w.truncated ? '（已截断）' : ''}`;
    })
    .join('、');
  return ok(
    `已导入表格 id=${value.sheet_id}「${value.sheet_name}」：${ws}\n来源文件：${value.source_path}` +
      (value.pending ? '\n（以上结果在事务中暂存，commit 后才生效）' : '') +
      (value.truncated ? '\n注意：源文件超出导入上限的部分已截断。' : '')
  );
}

function renderImportDocument(value) {
  const rows = (value.tables || [])
    .map((t) => {
      const srcRows = t.source_rows !== undefined ? t.source_rows : t.rows;
      const srcCols = t.source_cols !== undefined ? t.source_cols : t.cols;
      return `[${t.index}] ${t.name}：来源 ${srcRows} 行 × ${srcCols} 列${t.preview ? ' · ' + t.preview : ''}${t.truncated ? '（已截断）' : ''}`;
    })
    .join('\n');
  return ok(
    `已识别 ${value.detected_tables} 个表格，导入表格 id=${value.sheet_id}「${value.sheet_name}」：\n${rows}\n` +
      `来源文件：${value.source_path}` +
      (value.pending ? '\n（以上结果在事务中暂存，commit 后才生效）' : '') +
      (value.truncated ? '\n注意：部分表格超出导入上限，已截断。' : '')
  );
}

function renderBatch(value) {
  const outcomes = (value.outcomes || []).map((o) => `#${o.index} ${o.op}：${o.detail}`).join('\n');
  const sheets = (value.sheets || []).map((s) => `表格 id=${s.sheet_id}「${s.sheet_name}」→ rev ${s.rev}`).join('\n');
  return ok(`已原子执行 ${value.applied} 个操作，全部生效：\n${outcomes}` + (sheets ? '\n' + sheets : ''));
}

function renderBeginTxn(value) {
  const ttl = value.expires_at ? `（${value.expires_at} 前有效）` : '';
  const replaced = value.replaced_previous ? '；之前未完成的事务已作废' : '';
  return ok(
    `已开启事务 txn=${value.txn_id}${ttl}${replaced}` +
      (value.sheet_id ? `，目标表格 id=${value.sheet_id}「${value.sheet_name}」rev=${value.rev}` : '') +
      '。\n之后请给每个修改类工具传入 txn，最后调用 commit_sheet_transaction；任一步失败后事务作废，请 rollback 并重新读取。'
  );
}

function renderCommitTxn(value) {
  if (!value.sheets || !value.sheets.length) return ok(`事务 txn=${value.txn_id} 已提交（没有需要写入的改动）。`);
  const sheets = value.sheets.map((s) => `表格 id=${s.sheet_id}「${s.sheet_name}」→ rev ${s.rev}`).join('\n');
  return ok(`事务 txn=${value.txn_id} 已原子提交：\n${sheets}`);
}

// ---------- 执行包装 ----------

function agentKeyOf(exec) {
  const id = exec && exec.agent ? exec.agent.id : null;
  return id === null || id === undefined ? 'global' : String(id);
}

// 把错误统一成「消息里带状态与 code」：模型能据此判断是否需要重新读取。
function toolGuard(fn) {
  return async (args = {}, exec = {}) => {
    try {
      return await fn(args || {}, exec || {});
    } catch (error) {
      const code = (error && error.code) || 'AI_SHEET_ERROR';
      const state = (error && error.state) || STATE.UNCHANGED;
      const base = error && error.message ? error.message : String(error);
      const message = `${base}（状态：${state}；code=${code}）`;
      throw Object.assign(new Error(message), { code });
    }
  };
}

// 修改类：有 txn 就写入事务副本；否则先确认没有未提交事务，再按单次原子操作执行。
function txnAwareMutation(toolName, immediate) {
  return async (args, exec) => {
    const key = agentKeyOf(exec);
    if (args && args.txn) return txnOp(key, args.txn, toolName, args);
    assertNoOpenTransaction(key);
    return immediate(args);
  };
}

// 读取类：事务内读暂存副本（能读到自己刚写入的内容）。
function txnAwareRead(kind, immediate) {
  return async (args, exec) => {
    const key = agentKeyOf(exec);
    if (args && args.txn) return txnRead(key, args.txn, kind, args);
    assertNoOpenTransaction(key);
    return immediate(args);
  };
}

// ---------- 工具定义 ----------

const TOOL_DEFS = [
  {
    name: 'list_sheets',
    description: '列出所有 AI 表格（id、名称、尺寸、工作表数、更新时间、版本号、当前打开的是哪一张）。处理表格前可先用它找表格。',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: { txn: TXN_PARAMS.txn },
      required: []
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          sheets: {
            type: 'array',
            items: {
              type: 'object',
              additionalProperties: false,
              properties: {
                id: { type: 'integer' },
                name: { type: 'string' },
                rows: { type: 'integer' },
                cols: { type: 'integer' },
                created_at: { type: 'string' },
                updated_at: { type: 'string' },
                rev: { type: 'integer' },
                worksheet_count: { type: 'integer' },
                is_active: { type: 'boolean' }
              },
              required: ['id', 'name', 'rows', 'cols', 'updated_at', 'rev', 'worksheet_count', 'is_active']
            }
          },
          active: { type: 'object' },
          txn: { type: 'string' },
          pending: { type: 'boolean' }
        },
        required: ['sheets', 'active']
      },
      render: (_args, value) => renderListSheets(value)
    },
    execute: toolGuard(txnAwareRead('list_sheets', () => opListSheets()))
  },
  {
    name: 'list_worksheets',
    description: '列出指定表格内的全部工作表（名称、尺寸、哪个是活动工作表）。',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: { sheet_id: SHEET_PARAMS.sheet_id, txn: TXN_PARAMS.txn },
      required: []
    },
    output: {
      schema: metaSchema({
        worksheets: {
          type: 'array',
          items: {
            type: 'object',
            additionalProperties: false,
            properties: {
              id: { type: 'string' },
              name: { type: 'string' },
              rows: { type: 'integer' },
              cols: { type: 'integer' },
              active: { type: 'boolean' }
            },
            required: ['name', 'rows', 'cols', 'active']
          }
        }
      }, ['worksheets']),
      render: (_args, value) =>
        ok(`表格 id=${value.sheet_id}「${value.sheet_name}」的工作表：\n` +
          (value.worksheets || []).map((w) => `- 「${w.name}」${w.rows} 行 × ${w.cols} 列${w.active ? '（活动）' : ''}`).join('\n') +
          (value.pending ? '\n（事务暂存，未提交）' : ''))
    },
    execute: toolGuard(txnAwareRead('list_worksheets', (args) => opListWorksheets(args.sheet_id)))
  },
  {
    name: 'get_sheet_data',
    description: '读取表格单元格内容，返回非空单元格列表。省略 range 时返回整张工作表；返回结果有上限，超出时请用 range 缩小范围。',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        ...SHEET_PARAMS,
        range: { type: 'string', description: '区域，如 "A1:C10"；省略表示全部' },
        max_cells: { type: 'integer', description: '最多返回的单元格数，默认 800，最大 5000' },
        txn: TXN_PARAMS.txn
      },
      required: []
    },
    output: {
      schema: metaSchema({
        worksheet: { type: 'string' },
        range: { type: 'string' },
        total: { type: 'integer' },
        returned: { type: 'integer' },
        truncated: { type: 'boolean' },
        sheet_rows: { type: 'integer' },
        sheet_cols: { type: 'integer' },
        cells: {
          type: 'array',
          items: {
            type: 'object',
            additionalProperties: false,
            properties: { addr: { type: 'string' }, value: { type: 'string' } },
            required: ['addr', 'value']
          }
        }
      }, ['worksheet', 'total', 'returned', 'truncated', 'cells']),
      render: (_args, value) => renderSheetData(value)
    },
    execute: toolGuard(txnAwareRead('read_cells', (args) => opReadCells({
      sheet_id: args.sheet_id,
      worksheet: args.worksheet,
      range: args.range,
      max_cells: args.max_cells
    })))
  },
  {
    name: 'set_cells',
    description: '写入或修改单元格内容。value 为空字符串表示清除该单元格；以 = 开头的 value 写为公式。单次调用原子生效，失败时不会写入任何单元格。',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        ...SHEET_PARAMS,
        cells: CELLS_PARAM,
        ...TXN_PARAMS
      },
      required: ['cells']
    },
    output: {
      schema: metaSchema({
        worksheet: { type: 'string' },
        written: { type: 'integer' },
        cleared: { type: 'integer' }
      }, ['worksheet']),
      render: (_args, value) =>
        ok(`已写入表格 id=${value.sheet_id}「${value.sheet_name}」/「${value.worksheet}」：写入 ${value.written} 个，清除 ${value.cleared} 个。` +
          (value.pending ? '\n（事务暂存，commit 后才生效）' : ''))
    },
    execute: toolGuard(txnAwareMutation('set_cells', (args) => opSetCells(args)))
  },
  {
    name: 'clear_range',
    description: '清空指定区域的所有单元格。单次调用原子生效。',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: { ...SHEET_PARAMS, range: { type: 'string', description: '区域，如 "A1:C10"' }, ...TXN_PARAMS },
      required: ['range']
    },
    output: {
      schema: metaSchema({
        worksheet: { type: 'string' },
        range: { type: 'string' },
        cleared: { type: 'integer' }
      }, ['worksheet', 'range', 'cleared']),
      render: (_args, value) => ok(`已清空「${value.worksheet}」的 ${value.range}，共 ${value.cleared} 个单元格。` +
        (value.pending ? '\n（事务暂存，commit 后才生效）' : ''))
    },
    execute: toolGuard(txnAwareMutation('clear_range', (args) => opClearRange(args)))
  },
  {
    name: 'create_sheet',
    description: '新建一个空白 AI 表格（一个表格可包含多个工作表）。返回新表格 ID。',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: { name: { type: 'string', description: '表格名称' }, txn: TXN_PARAMS.txn },
      required: ['name']
    },
    output: {
      schema: metaSchema(),
      render: (_args, value) => ok(`已创建表格 id=${value.sheet_id}「${value.sheet_name}」。` +
        (value.pending ? '\n（事务暂存，commit 后才生效）' : ''))
    },
    execute: toolGuard(txnAwareMutation('create_sheet', (args) => opCreateSheet({ name: args.name })))
  },
  {
    name: 'delete_sheet',
    description: '删除指定 AI 表格（连同其分享链接）。此操作不可恢复。',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: { sheet_id: { type: 'integer', description: '要删除的表格 ID' }, txn: TXN_PARAMS.txn },
      required: ['sheet_id']
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          deleted: { type: 'boolean' },
          sheet_id: { type: 'integer' },
          sheet_name: { type: 'string' },
          txn: { type: 'string' },
          pending: { type: 'boolean' }
        },
        required: ['deleted', 'sheet_id', 'sheet_name']
      },
      render: (_args, value) => ok(`已删除表格 id=${value.sheet_id}「${value.sheet_name}」。` +
        (value.pending ? '\n（事务暂存，commit 后才生效）' : ''))
    },
    execute: toolGuard(txnAwareMutation('delete_sheet', (args) => opDeleteSheet({ sheet_id: args.sheet_id })))
  },
  {
    name: 'create_worksheet',
    description: '在指定表格内新建一个空白工作表。单次调用原子生效。',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: { sheet_id: SHEET_PARAMS.sheet_id, name: { type: 'string', description: '工作表名称' }, ...TXN_PARAMS },
      required: ['name']
    },
    output: {
      schema: metaSchema({
        worksheet: { type: 'string' },
        worksheet_id: { type: 'string' }
      }, ['worksheet']),
      render: (_args, value) => ok(`已在表格 id=${value.sheet_id}「${value.sheet_name}」新建工作表「${value.worksheet}」。` +
        (value.pending ? '\n（事务暂存，commit 后才生效）' : ''))
    },
    execute: toolGuard(txnAwareMutation('create_worksheet', (args) => opCreateWorksheet(args)))
  },
  {
    name: 'delete_worksheet',
    description: '删除指定表格内的某个工作表（不能删除最后一个工作表）。',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        sheet_id: SHEET_PARAMS.sheet_id,
        worksheet: { type: 'string', description: '要删除的工作表名称' },
        ...TXN_PARAMS
      },
      required: ['worksheet']
    },
    output: {
      schema: metaSchema({ worksheet: { type: 'string' } }, ['worksheet']),
      render: (_args, value) => ok(`已删除表格 id=${value.sheet_id}「${value.sheet_name}」的工作表「${value.worksheet}」。` +
        (value.pending ? '\n（事务暂存，commit 后才生效）' : ''))
    },
    execute: toolGuard(txnAwareMutation('delete_worksheet', (args) => opDeleteWorksheet(args)))
  },
  {
    name: 'insert_rows',
    description: '在指定行号前插入空白行（原位置及以下行整体下移）。单次调用原子生效。',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        ...SHEET_PARAMS,
        start_row: { type: 'integer', description: '行号（从 1 开始），在该行前插入' },
        count: { type: 'integer', description: '插入行数，默认 1，最多 50' },
        ...TXN_PARAMS
      },
      required: ['start_row']
    },
    output: {
      schema: metaSchema({ worksheet: { type: 'string' }, count: { type: 'integer' }, start: { type: 'integer' } }, ['worksheet', 'count', 'start']),
      render: (_args, value) => ok(`已在「${value.worksheet}」第 ${value.start} 行前插入 ${value.count} 行。` +
        (value.pending ? '\n（事务暂存，commit 后才生效）' : ''))
    },
    execute: toolGuard(txnAwareMutation('insert_rows', (args) => opInsertRows(args)))
  },
  {
    name: 'delete_rows',
    description: '从指定行号开始删除若干行（其下内容上移）。单次调用原子生效。',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        ...SHEET_PARAMS,
        start_row: { type: 'integer', description: '起始行号（从 1 开始）' },
        count: { type: 'integer', description: '删除行数，默认 1，最多 50' },
        ...TXN_PARAMS
      },
      required: ['start_row']
    },
    output: {
      schema: metaSchema({ worksheet: { type: 'string' }, count: { type: 'integer' }, start: { type: 'integer' } }, ['worksheet', 'count', 'start']),
      render: (_args, value) => ok(`已从「${value.worksheet}」第 ${value.start} 行开始删除 ${value.count} 行。` +
        (value.pending ? '\n（事务暂存，commit 后才生效）' : ''))
    },
    execute: toolGuard(txnAwareMutation('delete_rows', (args) => opDeleteRows(args)))
  },
  {
    name: 'insert_columns',
    description: '在指定列前插入空白列（原位置及以右列整体右移）。单次调用原子生效。',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        ...SHEET_PARAMS,
        start_col: { type: 'string', description: '列字母，如 "B"，在该列前插入' },
        count: { type: 'integer', description: '插入列数，默认 1，最多 50' },
        ...TXN_PARAMS
      },
      required: ['start_col']
    },
    output: {
      schema: metaSchema({ worksheet: { type: 'string' }, count: { type: 'integer' }, start: { type: 'integer' } }, ['worksheet', 'count', 'start']),
      render: (_args, value) => ok(`已在「${value.worksheet}」第 ${value.start} 列前插入 ${value.count} 列。` +
        (value.pending ? '\n（事务暂存，commit 后才生效）' : ''))
    },
    execute: toolGuard(txnAwareMutation('insert_columns', (args) => opInsertColumns(args)))
  },
  {
    name: 'delete_columns',
    description: '从指定列开始删除若干列（其右内容左移）。单次调用原子生效。',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        ...SHEET_PARAMS,
        start_col: { type: 'string', description: '起始列字母，如 "B"' },
        count: { type: 'integer', description: '删除列数，默认 1，最多 50' },
        ...TXN_PARAMS
      },
      required: ['start_col']
    },
    output: {
      schema: metaSchema({ worksheet: { type: 'string' }, count: { type: 'integer' }, start: { type: 'integer' } }, ['worksheet', 'count', 'start']),
      render: (_args, value) => ok(`已从「${value.worksheet}」第 ${value.start} 列开始删除 ${value.count} 列。` +
        (value.pending ? '\n（事务暂存，commit 后才生效）' : ''))
    },
    execute: toolGuard(txnAwareMutation('delete_columns', (args) => opDeleteColumns(args)))
  },
  {
    name: 'apply_sheet_changes',
    description: '原子批量：在一次调用里按顺序执行多个表格操作。任一操作失败则整批回滚，表格保持调用前状态。' +
      '有依赖关系的修改（如先建工作表再写入、先插入行再写单元格）应合并到这里一次完成，而不是拆成多次调用。' +
      '它自带一次短事务，与 begin_sheet_transaction 的跨调用事务互斥：存在未提交事务时会被拒绝（TXN_OPEN）。',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        sheet_id: {
          type: 'integer',
          description: '默认目标表格 ID；ops 里省略 sheet_id 时用它（再省略则用当前打开的表格）'
        },
        expect_rev: {
          type: 'integer',
          description: '默认目标表格的期望版本号；不匹配则整批拒绝，表格保持不变'
        },
        ops: {
          type: 'array',
          description: '按顺序执行的操作；每个操作用 op 字段选择类型，其余字段与对应工具参数一致',
          items: {
            type: 'object',
            additionalProperties: false,
            properties: {
              op: { type: 'string', description: '操作名：set_cells / clear_range / create_worksheet / delete_worksheet / insert_rows / delete_rows / insert_columns / delete_columns / create_sheet / delete_sheet / import_spreadsheet_file / import_document_tables' },
              sheet_id: { type: 'integer' },
              worksheet: { type: 'string' },
              cells: CELLS_PARAM,
              range: { type: 'string' },
              start_row: { type: 'integer' },
              start_col: { type: 'string' },
              count: { type: 'integer' },
              name: { type: 'string' },
              path: { type: 'string' },
              tables: { type: 'array', items: { type: 'integer' } }
            },
            required: ['op']
          }
        }
      },
      required: ['ops']
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          applied: { type: 'integer' },
          sheets: {
            type: 'array',
            items: {
              type: 'object',
              additionalProperties: false,
              properties: {
                sheet_id: { type: 'integer' },
                sheet_name: { type: 'string' },
                rev: { type: 'integer' },
                updated_at: { type: 'string' }
              },
              required: ['sheet_id', 'sheet_name', 'rev', 'updated_at']
            }
          },
          outcomes: {
            type: 'array',
            items: {
              type: 'object',
              additionalProperties: false,
              properties: {
                index: { type: 'integer' },
                op: { type: 'string' },
                detail: { type: 'string' }
              },
              required: ['index', 'op', 'detail']
            }
          }
        },
        required: ['applied', 'sheets', 'outcomes']
      },
      render: (_args, value) => renderBatch(value)
    },
    execute: toolGuard(async (args, exec) => {
      const key = agentKeyOf(exec);
      assertNoOpenTransaction(key);
      return applySheetBatch(key, args);
    })
  },
  {
    name: 'begin_sheet_transaction',
    description: '开启一个跨多次工具调用的事务。之后给修改类工具传入返回的 txn，所有改动先暂存在事务里，' +
      '最后 commit_sheet_transaction 原子提交，或 rollback_sheet_transaction 全部放弃。任一步失败后事务作废，不会留下半成品。' +
      '如果能一次规划完依赖步骤，优先用 apply_sheet_changes（更短、更不容易忘记提交）。',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        sheet_id: { type: 'integer', description: '事务主要操作的表格 ID（可选，便于返回 rev）' },
        ttl_seconds: { type: 'integer', description: '空闲超时秒数，默认 300，范围 30–3600' }
      },
      required: []
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          txn_id: { type: 'string' },
          expires_at: { type: 'string' },
          replaced_previous: { type: 'boolean' },
          sheet_id: { type: 'integer' },
          sheet_name: { type: 'string' },
          rev: { type: 'integer' },
          updated_at: { type: 'string' }
        },
        required: ['txn_id', 'expires_at', 'replaced_previous']
      },
      render: (_args, value) => renderBeginTxn(value)
    },
    execute: toolGuard(async (args, exec) => beginTransaction(agentKeyOf(exec), args))
  },
  {
    name: 'commit_sheet_transaction',
    description: '原子提交事务中的全部修改。提交前会重新校验涉及表格的版本号：期间被网页或其他操作修改过则整体拒绝，表格保持不变。',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: { txn: { type: 'string', description: '事务 ID' } },
      required: ['txn']
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          txn_id: { type: 'string' },
          committed: { type: 'boolean' },
          sheets: {
            type: 'array',
            items: {
              type: 'object',
              additionalProperties: false,
              properties: {
                sheet_id: { type: 'integer' },
                sheet_name: { type: 'string' },
                rev: { type: 'integer' },
                updated_at: { type: 'string' }
              },
              required: ['sheet_id', 'sheet_name', 'rev', 'updated_at']
            }
          }
        },
        required: ['txn_id', 'committed', 'sheets']
      },
      render: (_args, value) => renderCommitTxn(value)
    },
    execute: toolGuard(async (args, exec) => commitTransaction(agentKeyOf(exec), args.txn))
  },
  {
    name: 'rollback_sheet_transaction',
    description: '放弃事务中的全部修改，表格恢复事务开始前的状态。事务失败或不想继续时调用（已作废的事务也可以回滚清理）。',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: { txn: { type: 'string', description: '事务 ID' } },
      required: ['txn']
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          txn_id: { type: 'string' },
          rolled_back: { type: 'boolean' }
        },
        required: ['txn_id', 'rolled_back']
      },
      render: (_args, value) => ok(`已回滚事务 txn=${value.txn_id}，表格保持事务开始前的状态。`)
    },
    execute: toolGuard(async (args, exec) => rollbackTransaction(agentKeyOf(exec), args.txn))
  },
  {
    name: 'import_spreadsheet_file',
    description: '把用户上传的 .xlsx / .xls 文件导入为新的 AI 表格（每张源工作表对应一个工作表）。返回新表格 ID 与原文件路径；用户要求把 Excel 放进 AI 表格时使用。',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        path: { type: 'string', description: '文件的绝对路径（用户上传文件时消息里会给出保存后的路径）' },
        name: { type: 'string', description: '新表格名称；省略用文件名' },
        txn: TXN_PARAMS.txn
      },
      required: ['path']
    },
    output: {
      schema: metaSchema({
        source_path: { type: 'string' },
        source_kind: { type: 'string' },
        truncated: { type: 'boolean' },
        worksheets: {
          type: 'array',
          items: {
            type: 'object',
            additionalProperties: false,
            properties: {
              name: { type: 'string' },
              rows: { type: 'integer' },
              cols: { type: 'integer' },
              source_rows: { type: 'integer' },
              source_cols: { type: 'integer' },
              truncated: { type: 'boolean' }
            },
            required: ['name', 'rows', 'cols']
          }
        }
      }, ['source_path', 'source_kind', 'worksheets']),
      render: (_args, value) => renderImportSpreadsheet(value)
    },
    execute: toolGuard(txnAwareMutation('import_spreadsheet_file', (args) => opImportSpreadsheet({ path: args.path, name: args.name })))
  },
  {
    name: 'import_document_tables',
    description: '从用户上传的 .docx / .pdf 文件中提取表格并导入为新的 AI 表格（每个识别到的表格对应一个工作表）。返回新表格 ID 与原文件路径；省略 tables 时导入全部表格。',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        path: { type: 'string', description: '文件的绝对路径（用户上传文件时消息里会给出保存后的路径）' },
        name: { type: 'string', description: '新表格名称；省略用文件名' },
        tables: {
          type: 'array',
          description: '只导入指定编号的表格（从 1 开始）；省略表示全部',
          items: { type: 'integer' }
        },
        txn: TXN_PARAMS.txn
      },
      required: ['path']
    },
    output: {
      schema: metaSchema({
        source_path: { type: 'string' },
        source_kind: { type: 'string' },
        detected_tables: { type: 'integer' },
        truncated: { type: 'boolean' },
        tables: {
          type: 'array',
          items: {
            type: 'object',
            additionalProperties: false,
            properties: {
              index: { type: 'integer' },
              name: { type: 'string' },
              rows: { type: 'integer' },
              cols: { type: 'integer' },
              source_rows: { type: 'integer' },
              source_cols: { type: 'integer' },
              preview: { type: 'string' },
              truncated: { type: 'boolean' }
            },
            required: ['index', 'name', 'rows', 'cols']
          }
        }
      }, ['source_path', 'source_kind', 'detected_tables', 'tables']),
      render: (_args, value) => renderImportDocument(value)
    },
    execute: toolGuard(txnAwareMutation('import_document_tables', (args) => opImportDocumentTables({ path: args.path, name: args.name, tables: args.tables })))
  }
];

// 系统提示词：工具清单、表格优先规则与一致性规则
export const PROMPT_SECTION = [
  'AI 表格模式：你可以直接读写用户的 AI 表格应用（在系统浏览器里打开的表格）。',
  '可用工具：list_sheets、list_worksheets、get_sheet_data、set_cells、clear_range、create_sheet、delete_sheet、create_worksheet、delete_worksheet、insert_rows、delete_rows、insert_columns、delete_columns、apply_sheet_changes、begin_sheet_transaction、commit_sheet_transaction、rollback_sheet_transaction、import_spreadsheet_file、import_document_tables。',
  '【优先规则】凡是涉及表格的读取、写入、结构变化、列举、导入，优先使用上述 AI 表格工具；不要用通用文件读取或代码解析去代替表格操作。',
  '【原子性与一致性】每个修改类工具单次调用要么完整生效、要么完全不生效；失败结果的末尾会注明「状态：未变更 / 已回滚 / 事务已作废」和 code，不要假设失败的调用已经写入。',
  '【依赖步骤】多个有依赖的修改（先建工作表再写入、先插行再写单元格、先建表再导入）应合并成一次 apply_sheet_changes 调用；任一操作失败则整批回滚。apply_sheet_changes 自带短事务，与 begin_sheet_transaction 互斥：不要把它放进未提交的跨调用事务里。',
  '【跨步事务】需要多轮读取/写入穿插时，先 begin_sheet_transaction，之后所有读写都带同一个 txn，最后 commit_sheet_transaction；任一步失败后事务作废，后续调用会返回 TXN_ABORTED，此时 rollback_sheet_transaction 并重新读取，不要继续凭旧假设写入。',
  '【版本校验】覆盖已有表格前可传 expect_rev（来自最近一次读取结果的 rev）；返回 REV_CONFLICT 表示表格已被网页编辑或另一次操作修改，本次未写入，请重新读取后再决定。',
  '失败后不要继续执行依赖它的后续步骤：先重新读取确认实际状态，再继续或回滚。',
  '用户上传 .xlsx/.xls 并要求把内容放进表格时，调用 import_spreadsheet_file；上传 .docx/.pdf 需要其中的表格时，调用 import_document_tables。导入结果会给出新表格 ID 与来源文件路径，回复中要把这两项告诉用户。',
  'sheet_id 省略表示当前打开的表格（没有打开的表格且存在多张表时必须显式指定）；worksheet 省略表示活动工作表；单元格地址用 A1 记法；以 = 开头的值表示公式。',
  '修改类工具执行后网页会在几秒内自动刷新。回复时不要用 Markdown 表格复述整张表，也不要粘贴全部数据。'
].join('\n');

function activeContextText() {
  try {
    const summary = getStore().activeSummary();
    if (!summary) {
      return 'AI 表格：当前没有在浏览器中打开的表格。可用 list_sheets 查看全部表格，或用 create_sheet 新建。';
    }
    if (summary.error) {
      return `AI 表格：表格 id=${summary.sheet_id}「${summary.sheet_name}」的数据当前无法读取（${summary.error}）。`;
    }
    const lines = [
      'AI 表格 · 浏览器中最近打开的表格',
      `表格：「${summary.sheet_name}」(id=${summary.sheet_id})；活动工作表「${summary.worksheet}」；尺寸 ${summary.worksheet_rows} 行 × ${summary.worksheet_cols} 列；共 ${summary.worksheet_count} 个工作表。`
    ];
    if (summary.reported_at) lines.push(`浏览器页面最后同步：${summary.reported_at}`);
    lines.push('（这是浏览器页面最后一次报告的表格；省略 sheet_id 的工具作用于此表格。页面关闭后这里可能仍是最后一次的状态。）');
    return lines.join('\n');
  } catch (error) {
    return 'AI 表格：无法读取当前表格状态（' + (error instanceof Error ? error.message : String(error)) + '）。';
  }
}

export function apply(ctx) {
  const disposers = [];
  for (const def of TOOL_DEFS) {
    disposers.push(ctx.tools.register(def));
  }
  disposers.push(
    ctx.systemPrompt.section({
      name: 'tool:ai-sheet',
      order: 2250,
      text: PROMPT_SECTION
    })
  );
  disposers.push(
    ctx.systemPrompt.context({
      name: 'ai-sheet:active',
      order: 105,
      text: () => activeContextText()
    })
  );
  return () => {
    for (const dispose of disposers.reverse()) {
      try {
        dispose();
      } catch {
        /* 忽略重复释放 */
      }
    }
    disposeTransactions();
  };
}

Object.defineProperties(apply, {
  name: { value: name },
  inject: { value: inject }
});

export default apply;
