"""生成导入测试夹具：xlsx / docx / pdf（仅测试用，无外部依赖）。"""
import os
from openpyxl import Workbook
from docx import Document

HERE = os.path.dirname(os.path.abspath(__file__))


def make_xlsx():
    wb = Workbook()
    ws = wb.active
    ws.title = "成绩"
    ws["A1"] = "姓名"
    ws["B1"] = "分数"
    ws["A2"] = "张三"
    ws["B2"] = 90
    ws["A3"] = "李四"
    ws["B3"] = 85
    ws2 = wb.create_sheet("备注")
    ws2["A1"] = "说明"
    ws2["A2"] = "这是一个测试"
    wb.save(os.path.join(HERE, "sample.xlsx"))


def make_docx():
    doc = Document()
    doc.add_paragraph("下面是测试表格：")
    table = doc.add_table(rows=3, cols=3)
    data = [["项目", "数量", "单价"], ["苹果", "3", "5"], ["香蕉", "2", "4"]]
    for r, row in enumerate(data):
        for c, value in enumerate(row):
            table.cell(r, c).text = value
    doc.add_paragraph("表格结束。")
    doc.save(os.path.join(HERE, "sample.docx"))


def pdf_escape(text):
    return text.replace("\\", "\\\\").replace("(", "\\(").replace(")", "\\)")


def make_pdf():
    # 3 行 x 2 列文本，按坐标摆放，供 pdf.js 文本聚类识别为表格
    lines = [
        (720, "Name", "Qty"),
        (700, "Apple", "3"),
        (680, "Banana", "2"),
    ]
    content = ["BT", "/F1 12 Tf", "40 760 Td", "(Test Table) Tj", "ET"]
    for y, left, right in lines:
        content.append(f"BT /F1 12 Tf 50 {y} Td ({pdf_escape(left)}) Tj ET")
        content.append(f"BT /F1 12 Tf 220 {y} Td ({pdf_escape(right)}) Tj ET")
    stream = "\n".join(content).encode("latin1")
    objects = []
    objects.append(b"<< /Type /Catalog /Pages 2 0 R >>")
    objects.append(b"<< /Type /Pages /Kids [3 0 R] /Count 1 >>")
    objects.append(
        b"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>"
    )
    objects.append(b"<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>")
    objects.append(b"<< /Length " + str(len(stream)).encode() + b" >>\nstream\n" + stream + b"\nendstream")
    out = bytearray(b"%PDF-1.4\n")
    offsets = []
    for i, obj in enumerate(objects, start=1):
        offsets.append(len(out))
        out += f"{i} 0 obj\n".encode() + obj + b"\nendobj\n"
    xref_at = len(out)
    out += f"xref\n0 {len(objects) + 1}\n".encode()
    out += b"0000000000 65535 f \n"
    for offset in offsets:
        out += f"{offset:010d} 00000 n \n".encode()
    out += f"trailer\n<< /Size {len(objects) + 1} /Root 1 0 R >>\nstartxref\n{xref_at}\n%%EOF\n".encode()
    with open(os.path.join(HERE, "sample.pdf"), "wb") as fh:
        fh.write(out)


if __name__ == "__main__":
    make_xlsx()
    make_docx()
    make_pdf()
    print("fixtures written to", HERE)
