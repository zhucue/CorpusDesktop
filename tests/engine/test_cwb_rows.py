"""Result-set files of engine.cwb (no CWB needed)."""

from engine import cwb


def row(match, matchend, doc_id, sentence, start=-1, end=-1):
    return cwb.Row(match, matchend, doc_id, sentence, -1, start, end)


def test_write_and_read_rows(tmp_path):
    rows = [row(i * 3, i * 3 + 1, f"doc{i % 4}", i // 2, i, i + 2) for i in range(101)]
    cwb.write_rows(tmp_path / "s", cwb.RowSet.of(rows))
    # seven int32 per row: match, matchend, document, sentence, KPF, start and end
    assert (tmp_path / "s" / "rows.bin").stat().st_size == 101 * 28
    pages = [cwb.read_rows(tmp_path / "s", lo, lo + 10) for lo in range(0, 110, 10)]
    assert [r for p in pages for r in p] == rows
    assert cwb.read_rows(tmp_path / "s", 100, 150) == rows[100:]
    assert cwb.read_rows(tmp_path / "s", 200, 210) == []
    assert list(cwb.read_row_set(tmp_path / "s")) == rows
    cwb.write_rows(tmp_path / "empty", cwb.RowSet.of([]))
    assert cwb.read_rows(tmp_path / "empty", 0, 50) == []


def test_count_rows():
    rows = [row(0, 0, "a", 0), row(2, 3, "a", 0), row(9, 9, "a", 1), row(1, 1, "b", 0)]
    assert cwb.count_rows(cwb.RowSet.of(rows)) == cwb.Counts(4, 3, 2, True)
    assert cwb.count_rows(cwb.RowSet.of([])) == cwb.Counts(0, 0, 0, True)
