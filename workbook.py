"""Read contact rows from .xlsx without executing formulas or loading external data."""
import io
import json
import posixpath
import re
import sys
import xml.etree.ElementTree as ET
import zipfile

MAIN = "{http://schemas.openxmlformats.org/spreadsheetml/2006/main}"
DOC = "{http://schemas.openxmlformats.org/officeDocument/2006/relationships}"
REL = "{http://schemas.openxmlformats.org/package/2006/relationships}"


def read_workbook(data):
    with zipfile.ZipFile(io.BytesIO(data)) as z:
        if len(z.infolist()) > 1000 or sum(f.file_size for f in z.infolist()) > 50_000_000:
            raise ValueError("This workbook is too large. Export the lead tab as CSV.")
        wb = ET.fromstring(z.read("xl/workbook.xml"))
        rels = ET.fromstring(z.read("xl/_rels/workbook.xml.rels"))
        targets = {el.get("Id"): el.get("Target", "") for el in rels.findall(REL + "Relationship")
                   if el.get("TargetMode") != "External"}
        strings = []
        if "xl/sharedStrings.xml" in z.namelist():
            root = ET.fromstring(z.read("xl/sharedStrings.xml"))
            strings = ["".join(t.text or "" for t in item.iter(MAIN + "t")) for item in root]
        sheets = []
        count = 0
        for sheet in wb.iter(MAIN + "sheet"):
            target = targets.get(sheet.get(DOC + "id"), "")
            path = target.lstrip("/") if target.startswith("/") else posixpath.normpath("xl/" + target)
            if not path.startswith("xl/worksheets/") or path not in z.namelist():
                continue
            rows = []
            root = ET.fromstring(z.read(path))
            for row in root.iter(MAIN + "row"):
                cells = [""] * 80
                for cell in row.findall(MAIN + "c"):
                    label = re.match(r"[A-Z]+", cell.get("r", ""))
                    if not label:
                        continue
                    column = 0
                    for ch in label.group():
                        column = 26 * column + ord(ch) - 64
                    if column > 80:
                        continue
                    value = cell.findtext(MAIN + "v", default="")
                    if cell.get("t") == "s" and value:
                        value = strings[int(value)]
                    if cell.get("t") == "inlineStr":
                        value = "".join(t.text or "" for t in cell.iter(MAIN + "t"))
                    cells[column - 1] = value[:2000]
                while cells and not cells[-1]:
                    cells.pop()
                if cells:
                    rows.append([int(row.get("r", str(len(rows) + 1))), cells])
                    count += 1
                    if count > 10000:
                        raise ValueError("Split this workbook into files of up to 10,000 populated rows.")
            sheets.append({"sheet": sheet.get("name", "Sheet"), "rows": rows})
        return sheets


if __name__ == "__main__":
    try:
        print(json.dumps(read_workbook(sys.stdin.buffer.read()), ensure_ascii=True))
    except (KeyError, ValueError, IndexError, RuntimeError, zipfile.BadZipFile, ET.ParseError) as error:
        print(str(error), file=sys.stderr)
        sys.exit(1)
