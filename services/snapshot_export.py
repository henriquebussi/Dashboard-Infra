import csv
from io import BytesIO, StringIO

from openpyxl import Workbook
from openpyxl.chart import LineChart, Reference
from openpyxl.styles import Alignment, Font, PatternFill
from services.pdf_report import snapshot_pdf

from schemas import DashboardSnapshot


def safe_text(value):
    if isinstance(value, str) and value.lstrip().startswith(("=", "+", "-", "@")):
        return "'" + value
    return value


def render_snapshot(snapshot: DashboardSnapshot, fmt: str):
    buffer = BytesIO()
    if fmt == "csv":
        stream = StringIO(newline="")
        writer = csv.writer(stream)
        writer.writerow(["Área", "Filtros", "Estatística", "Valor atual", "Unidade", "Origem", "Amostra", "Valor da amostra", "Contexto"])
        for stat in snapshot.statistics:
            for point in stat.points or [None]:
                writer.writerow(map(safe_text, [snapshot.title, snapshot.scope, stat.name, stat.value, stat.unit,
                                                 stat.source, point.label if point else "", point.value if point else "",
                                                 stat.context]))
        return stream.getvalue().encode("utf-8-sig"), "text/csv"
    if fmt == "xlsx":
        book = Workbook()
        book.remove(book.active)
        for index, stat in enumerate(snapshot.statistics, 1):
            sheet = book.create_sheet(str(index))
            for row in [[snapshot.title, snapshot.scope], ["Estatística", "Valor atual", "Unidade", "Origem", "Contexto"],
                        [stat.name, stat.value, stat.unit, stat.source, stat.context], ["Amostra", "Valor"]]:
                sheet.append(list(map(safe_text, row)))
            for point in stat.points:
                sheet.append([safe_text(point.label), point.value])
            sheet.sheet_view.showGridLines = False
            sheet.freeze_panes = "A5"
            for row_number in (1, 2, 4):
                for cell in sheet[row_number]:
                    cell.fill = PatternFill("solid", fgColor="286B4C" if row_number == 1 else "EAF3ED")
                    cell.font = Font(bold=True, color="FFFFFF" if row_number == 1 else "286B4C")
            for row in sheet.iter_rows(min_row=6, max_col=2):
                if row[0].row % 2 == 0:
                    for cell in row:
                        cell.fill = PatternFill("solid", fgColor="F5F8F6")
            sheet.column_dimensions["A"].width = 38
            sheet.column_dimensions["B"].width = 65
            sheet.column_dimensions["E"].width = 65
            sheet["B1"].alignment = Alignment(wrap_text=True)
            sheet["E3"].alignment = Alignment(wrap_text=True)
            if stat.context:
                sheet.row_dimensions[3].height = 15 * ((len(stat.context) + 54) // 55)
            sheet.row_dimensions[1].height = 15 * sum(
                max(1, (len(line) + 59) // 60) for line in snapshot.scope.splitlines() or [""]
            )
            if stat.points:
                chart = LineChart()
                chart.title = stat.name
                chart.y_axis.title = stat.unit
                chart.add_data(Reference(sheet, min_col=2, min_row=5, max_row=sheet.max_row))
                chart.set_categories(Reference(sheet, min_col=1, min_row=5, max_row=sheet.max_row))
                chart.series[0].graphicalProperties.line.solidFill = "286B4C"
                sheet.add_chart(chart, "F2")
        book.save(buffer)
        return buffer.getvalue(), "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"

    return snapshot_pdf(snapshot), "application/pdf"
