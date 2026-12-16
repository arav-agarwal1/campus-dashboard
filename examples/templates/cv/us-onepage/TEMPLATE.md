# Template: us-onepage

- **Type:** resume
- **Engine:** lualatex
- **Page limit:** 1 page, US Letter
- **Packages:** `charter`, `titlesec`, `enumitem`, `needspace`, `microtype`, `geometry`, `xcolor`, `hyperref`
  (on BasicTeX: `sudo tlmgr install titlesec enumitem needspace` and `collection-fontsrecommended`)

## Compile

    cd cv && lualatex -interaction=nonstopmode main_<company>_<role>.tex

Anything other than exactly one page is a failure.

## Rules

- Copy the preamble unchanged; the dashboard rejects a resume whose preamble differs from `template.tex`.
- Single column, no tables for layout, no photo, no icon fonts, location as city and state only.
- Section order: Education, Experience, optional Leadership, optional Projects, Technical Skills.
- Section headings are bold uppercase with a rule, not small caps (small caps extract badly in ATS parsers).
- Entries use `\entry{Organization}{Dates}{Title}{Location}`; projects use `\entrynosub{Name \textnormal{--- Stack}}{Year}`;
  skills use `\skillrow{Category}{list}`.
- Every bullet: strong past-tense verb, what was built, and the result.
- Escape `&`, `%`, `#` and `_` in filled content.
- Put `\par` after an `\entry` that is followed by a bare `\noindent` detail line, or the detail runs onto the entry's line.
- Fill the page: the last line should end about 0.6–0.8 inches above the bottom edge.

## Content

Every entry in `template.tex` is a placeholder. Fill it only from the candidate profile (`PROFILE_PATH`).
