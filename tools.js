// AI 表格 · 预设半。
//
// 只在「AI表格模式」预设里挂载：注册表格读写工具、导入工具，
// 并通过 DSH 的 runtime context / system prompt 注入当前表格与使用规则。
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

export const name = 'ai-sheet-tools';
export const inject = ['tools', 'systemPrompt'];

const META_PROPS = {
  sheet_id: { type: 'integer', description: '表格 ID' },
  sheet_name: { type: 'string', description: '表格名称' },
  updated_at: { type: 'string', description: '最后更新时间' },
  rev: { type: 'integer', description: '版本号（用于页面刷新判断）' }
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

function ok(text) {
  return [{ type: 'text', text }];
}

function renderListSheets(value) {
  const sheets = value && Array.isArray(value.sheets) ? value.sheets : [];
  if (!sheets.length) return ok('（还没有任何表格）');
  const lines = sheets.map((s) => {
    const active = value.active && value.active.sheet_id === s.id ? ' · 当前打开' : '';
    return `id=${s.id} 「${s.name}」 ${s.rows} 行 × ${s.cols} 列 · ${s.worksheet_count} 个工作表 · 更新 ${s.updated_at}${active}`;
  });
  return ok('表格列表：\n' + lines.join('\n'));
}

function renderSheetData(value) {
  const cells = value && Array.isArray(value.cells) ? value.cells : [];
  const head = `表格 id=${value.sheet_id}「${value.sheet_name}」· 工作表「${value.worksheet}」` +
    (value.range ? ` · 区域 ${value.range}` : '') +
    ` · 非空单元格 ${value.total} 个`;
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
      (value.truncated ? '\n注意：部分表格超出导入上限，已截断。' : '')
  );
}

// ---------- 工具定义 ----------

const TOOL_DEFS = [
  {
    name: 'list_sheets',
    description: '列出所有 AI 表格（id、名称、尺寸、工作表数、更新时间、当前打开的是哪一张）。处理表格前可先用它找表格。',
    parameters: { type: 'object', additionalProperties: false, properties: {}, required: [] },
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
          active: { type: 'object' }
        },
        required: ['sheets', 'active']
      },
      render: (_args, value) => renderListSheets(value)
    },
    execute: async () => opListSheets()
  },
  {
    name: 'list_worksheets',
    description: '列出指定表格内的全部工作表（名称、尺寸、哪个是活动工作表）。',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: { sheet_id: SHEET_PARAMS.sheet_id },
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
          (value.worksheets || []).map((w) => `- 「${w.name}」${w.rows} 行 × ${w.cols} 列${w.active ? '（活动）' : ''}`).join('\n'))
    },
    execute: async (args) => opListWorksheets(args.sheet_id)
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
        max_cells: { type: 'integer', description: '最多返回的单元格数，默认 800，最大 5000' }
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
    execute: async (args) => opReadCells({
      sheet_id: args.sheet_id,
      worksheet: args.worksheet,
      range: args.range,
      max_cells: args.max_cells
    })
  },
  {
    name: 'set_cells',
    description: '写入或修改单元格内容。value 为空字符串表示清除该单元格；以 = 开头的 value 写为公式。',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        ...SHEET_PARAMS,
        cells: {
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
        }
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
        ok(`已写入表格 id=${value.sheet_id}「${value.sheet_name}」/「${value.worksheet}」：写入 ${value.written} 个，清除 ${value.cleared} 个。`)
    },
    execute: async (args) => opSetCells({ sheet_id: args.sheet_id, worksheet: args.worksheet, cells: args.cells })
  },
  {
    name: 'clear_range',
    description: '清空指定区域的所有单元格。',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: { ...SHEET_PARAMS, range: { type: 'string', description: '区域，如 "A1:C10"' } },
      required: ['range']
    },
    output: {
      schema: metaSchema({
        worksheet: { type: 'string' },
        range: { type: 'string' },
        cleared: { type: 'integer' }
      }, ['worksheet', 'range', 'cleared']),
      render: (_args, value) => ok(`已清空「${value.worksheet}」的 ${value.range}，共 ${value.cleared} 个单元格。`)
    },
    execute: async (args) => opClearRange({ sheet_id: args.sheet_id, worksheet: args.worksheet, range: args.range })
  },
  {
    name: 'create_sheet',
    description: '新建一个空白 AI 表格（一个表格可包含多个工作表）。返回新表格 ID。',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: { name: { type: 'string', description: '表格名称' } },
      required: ['name']
    },
    output: {
      schema: metaSchema(),
      render: (_args, value) => ok(`已创建表格 id=${value.sheet_id}「${value.sheet_name}」。`)
    },
    execute: async (args) => opCreateSheet({ name: args.name })
  },
  {
    name: 'delete_sheet',
    description: '删除指定 AI 表格（连同其分享链接）。此操作不可恢复。',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: { sheet_id: { type: 'integer', description: '要删除的表格 ID' } },
      required: ['sheet_id']
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          deleted: { type: 'boolean' },
          sheet_id: { type: 'integer' },
          sheet_name: { type: 'string' }
        },
        required: ['deleted', 'sheet_id', 'sheet_name']
      },
      render: (_args, value) => ok(`已删除表格 id=${value.sheet_id}「${value.sheet_name}」。`)
    },
    execute: async (args) => opDeleteSheet({ sheet_id: args.sheet_id })
  },
  {
    name: 'create_worksheet',
    description: '在指定表格内新建一个空白工作表。',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: { sheet_id: SHEET_PARAMS.sheet_id, name: { type: 'string', description: '工作表名称' } },
      required: ['name']
    },
    output: {
      schema: metaSchema({
        worksheet: { type: 'string' },
        worksheet_id: { type: 'string' }
      }, ['worksheet']),
      render: (_args, value) => ok(`已在表格 id=${value.sheet_id}「${value.sheet_name}」新建工作表「${value.worksheet}」。`)
    },
    execute: async (args) => opCreateWorksheet({ sheet_id: args.sheet_id, name: args.name })
  },
  {
    name: 'delete_worksheet',
    description: '删除指定表格内的某个工作表（不能删除最后一个工作表）。',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: { sheet_id: SHEET_PARAMS.sheet_id, worksheet: { type: 'string', description: '要删除的工作表名称' } },
      required: ['worksheet']
    },
    output: {
      schema: metaSchema({ worksheet: { type: 'string' } }, ['worksheet']),
      render: (_args, value) => ok(`已删除表格 id=${value.sheet_id}「${value.sheet_name}」的工作表「${value.worksheet}」。`)
    },
    execute: async (args) => opDeleteWorksheet({ sheet_id: args.sheet_id, worksheet: args.worksheet })
  },
  {
    name: 'insert_rows',
    description: '在指定行号前插入空白行（原位置及以下行整体下移）。',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        ...SHEET_PARAMS,
        start_row: { type: 'integer', description: '行号（从 1 开始），在该行前插入' },
        count: { type: 'integer', description: '插入行数，默认 1，最多 50' }
      },
      required: ['start_row']
    },
    output: {
      schema: metaSchema({ worksheet: { type: 'string' }, count: { type: 'integer' }, start: { type: 'integer' } }, ['worksheet', 'count', 'start']),
      render: (_args, value) => ok(`已在「${value.worksheet}」第 ${value.start} 行前插入 ${value.count} 行。`)
    },
    execute: async (args) => opInsertRows({ sheet_id: args.sheet_id, worksheet: args.worksheet, start_row: args.start_row, count: args.count })
  },
  {
    name: 'delete_rows',
    description: '从指定行号开始删除若干行（其下内容上移）。',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        ...SHEET_PARAMS,
        start_row: { type: 'integer', description: '起始行号（从 1 开始）' },
        count: { type: 'integer', description: '删除行数，默认 1，最多 50' }
      },
      required: ['start_row']
    },
    output: {
      schema: metaSchema({ worksheet: { type: 'string' }, count: { type: 'integer' }, start: { type: 'integer' } }, ['worksheet', 'count', 'start']),
      render: (_args, value) => ok(`已从「${value.worksheet}」第 ${value.start} 行开始删除 ${value.count} 行。`)
    },
    execute: async (args) => opDeleteRows({ sheet_id: args.sheet_id, worksheet: args.worksheet, start_row: args.start_row, count: args.count })
  },
  {
    name: 'insert_columns',
    description: '在指定列前插入空白列（原位置及以右列整体右移）。',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        ...SHEET_PARAMS,
        start_col: { type: 'string', description: '列字母，如 "B"，在该列前插入' },
        count: { type: 'integer', description: '插入列数，默认 1，最多 50' }
      },
      required: ['start_col']
    },
    output: {
      schema: metaSchema({ worksheet: { type: 'string' }, count: { type: 'integer' }, start: { type: 'integer' } }, ['worksheet', 'count', 'start']),
      render: (_args, value) => ok(`已在「${value.worksheet}」第 ${value.start} 列前插入 ${value.count} 列。`)
    },
    execute: async (args) => opInsertColumns({ sheet_id: args.sheet_id, worksheet: args.worksheet, start_col: args.start_col, count: args.count })
  },
  {
    name: 'delete_columns',
    description: '从指定列开始删除若干列（其右内容左移）。',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        ...SHEET_PARAMS,
        start_col: { type: 'string', description: '起始列字母，如 "B"' },
        count: { type: 'integer', description: '删除列数，默认 1，最多 50' }
      },
      required: ['start_col']
    },
    output: {
      schema: metaSchema({ worksheet: { type: 'string' }, count: { type: 'integer' }, start: { type: 'integer' } }, ['worksheet', 'count', 'start']),
      render: (_args, value) => ok(`已从「${value.worksheet}」第 ${value.start} 列开始删除 ${value.count} 列。`)
    },
    execute: async (args) => opDeleteColumns({ sheet_id: args.sheet_id, worksheet: args.worksheet, start_col: args.start_col, count: args.count })
  },
  {
    name: 'import_spreadsheet_file',
    description: '把用户上传的 .xlsx / .xls 文件导入为新的 AI 表格（每张源工作表对应一个工作表）。返回新表格 ID 与原文件路径；用户要求把 Excel 放进 AI 表格时使用。',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        path: { type: 'string', description: '文件的绝对路径（用户上传文件时消息里会给出保存后的路径）' },
        name: { type: 'string', description: '新表格名称；省略用文件名' }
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
    execute: async (args) => opImportSpreadsheet({ path: args.path, name: args.name })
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
        }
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
    execute: async (args) => opImportDocumentTables({ path: args.path, name: args.name, tables: args.tables })
  }
];

// 系统提示词：明确工具清单与「表格优先」规则
export const PROMPT_SECTION = [
  'AI 表格模式：你可以直接读写用户的 AI 表格应用（在系统浏览器里打开的表格）。',
  '可用工具：list_sheets、list_worksheets、get_sheet_data、set_cells、clear_range、create_sheet、delete_sheet、create_worksheet、delete_worksheet、insert_rows、delete_rows、insert_columns、delete_columns、import_spreadsheet_file、import_document_tables。',
  '【优先规则】凡是涉及表格的读取、写入、结构变化、列举、导入，优先使用上述 AI 表格工具；不要用通用文件读取或代码解析去代替表格操作。',
  '用户上传 .xlsx/.xls 并要求把内容放进表格时，调用 import_spreadsheet_file；上传 .docx/.pdf 需要其中的表格时，调用 import_document_tables。导入结果会给出新表格 ID 与来源文件路径，回复中要把这两项告诉用户。',
  'sheet_id 省略表示当前打开的表格；worksheet 省略表示活动工作表；单元格地址用 A1 记法；以 = 开头的值表示公式。',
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
  };
}

Object.defineProperties(apply, {
  name: { value: name },
  inject: { value: inject }
});

export default apply;
