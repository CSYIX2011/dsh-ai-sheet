// .docx / .pdf -> 表格数据（文档内每个表格一项）。
import { assertReadableFile, detectFileKind, assertSupportedKind, clampTable, tablePreview } from './shared.js';
import { htmlToTables } from './html-table.js';
import { readPdfTables } from './pdf.js';

async function loadMammoth() {
  const mod = await import('mammoth');
  return mod.default || mod;
}

export async function readDocumentTables(filePath) {
  const file = assertReadableFile(filePath);
  const kind = assertSupportedKind(detectFileKind(file));

  let rawTables = [];
  if (kind === 'pdf') {
    rawTables = await readPdfTables(file.path);
  } else if (kind === 'docx') {
    const mammoth = await loadMammoth();
    let result;
    try {
      result = await mammoth.convertToHtml({ path: file.path });
    } catch (error) {
      throw new Error('读取 Word 失败：' + (error instanceof Error ? error.message : String(error)));
    }
    rawTables = htmlToTables(result.value);
  } else {
    throw new Error('只支持 .docx / .pdf 文件这里只提取表格；Excel 请用 import_spreadsheet_file');
  }

  const tables = [];
  rawTables.forEach((raw, index) => {
    const clamped = clampTable(raw.cells, raw.maxR, raw.maxC);
    if (Object.keys(clamped.cells).length === 0) return;
    tables.push({
      index: index + 1,
      name: '表格' + (index + 1),
      cells: clamped.cells,
      maxR: clamped.maxR,
      maxC: clamped.maxC,
      truncated: clamped.truncated,
      preview: tablePreview(clamped.cells)
    });
  });
  if (!tables.length) {
    throw new Error(
      kind === 'pdf'
        ? '这个 PDF 里没有检测到表格（扫描件或复杂排版可能识别不到，可先转换为可编辑表格）'
        : '这个 Word 文档里没有检测到表格'
    );
  }
  return { kind, name: file.baseName || '导入表格', tables };
}
