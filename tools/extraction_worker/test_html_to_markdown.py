from __future__ import annotations

from pathlib import Path
import sys
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parent))

from html_to_markdown import html_to_markdown


class HtmlToMarkdownTest(unittest.TestCase):
    def test_cell_whitespace_and_newlines_collapsed(self):
        html = b"""<!doctype html><html><body><main>
        <table>
          <tr><th>Question</th><th>Count</th></tr>
          <tr><td>Total\n   first-time, first-year\n   applicants</td><td>4,\n123</td></tr>
        </table>
        </main></body></html>"""
        md = html_to_markdown(html)
        self.assertIn("| Total first-time, first-year applicants |", md)
        self.assertNotIn("Total\n", md)

    def test_checkboxes_and_radios_preserve_checked_state(self):
        html = b"""<!doctype html><html><body><main>
        <p>
          <label><input type="checkbox"> Yes</label>
          <label><input type="checkbox" checked="checked"> No</label>
          <label><input type="radio" checked> AltYes</label>
          <label><input type="checkbox" checked="false"> AltNo</label>
        </p>
        </main></body></html>"""
        md = html_to_markdown(html)
        self.assertIn("[ ] Yes [x] No", md)
        self.assertIn("[x] AltYes", md)
        self.assertIn("[ ] AltNo", md)

    def test_accordion_ul_containing_tables_and_headings_not_flattened(self):
        # Kennesaw pattern: <ul class="accordion"><li><h3>Section C</h3><table>...</table></li></ul>
        html = b"""<!doctype html><html><body><main>
        <ul class="accordion is_">
          <li class="accordion_item">
            <h3>C1. First-time, first-year admission</h3>
            <table>
              <tr><th>Category</th><th>Count</th></tr>
              <tr><td>Total first-time, first-year (degree-seeking) who applied</td><td>33,513</td></tr>
              <tr><td>Total first-time, first-year (degree-seeking) who were admitted</td><td>26,622</td></tr>
            </table>
          </li>
        </ul>
        <ul>
          <li>Bullet one</li>
          <li>Bullet two</li>
        </ul>
        </main></body></html>"""
        md = html_to_markdown(html)
        self.assertIn("### C1. First-time, first-year admission", md)
        self.assertIn("| Total first-time, first-year (degree-seeking) who applied | 33,513 |", md)
        self.assertIn("| Total first-time, first-year (degree-seeking) who were admitted | 26,622 |", md)
        self.assertIn("- Bullet one\n- Bullet two", md)

    def test_nested_layout_table_descends_to_inner_data_table(self):
        html = b"""<!doctype html><html><body><main>
        <table>
          <tr><td>
            <table>
              <tr><th>Metric</th><th>Value</th></tr>
              <tr><td>Applications</td><td>1,250</td></tr>
            </table>
          </td></tr>
        </table>
        </main></body></html>"""
        md = html_to_markdown(html)
        self.assertIn("| Metric | Value |", md)
        self.assertIn("| Applications | 1,250 |", md)

    def test_paragraph_trailing_strong_not_sliced_onto_prefix(self):
        html = b"""<!doctype html><html><body><main>
        <p>Does your institution offer an early decision plan? <strong>No</strong></p>
        <p><strong>Early Decision</strong> Details follow.</p>
        </main></body></html>"""
        md = html_to_markdown(html)
        self.assertIn("Does your institution offer an early decision plan? No", md)
        self.assertNotIn("**No**", md)
        self.assertIn("**Early Decision** Details follow.", md)


if __name__ == "__main__":
    unittest.main()
