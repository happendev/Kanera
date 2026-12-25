# Media preview fixtures

These tiny generated files exercise audio/video decoding and playback across attachment surfaces.
They contain no external media. The committed bytes let CI run without FFmpeg; regenerate locally:

```bash
ffmpeg -f lavfi -i testsrc2=size=64x64:rate=10 -t 0.5 -c:v libvpx -b:v 30k -an -y e2e/fixtures/preview.webm
ffmpeg -f lavfi -i sine=frequency=440:sample_rate=8000 -t 0.5 -c:a pcm_s16le -y e2e/fixtures/preview.wav
```

## Images and documents

`sample.png`, `sample.jpg`, `sample.pdf` and `sample.docx` are committed E2E-owned samples.
They were copied from the demo assets when separating the suites; tests read only these copies.
Demo renames, replacement media and deletions must not change these fixtures. The two distinct
images exercise editor reordering; the PDF and DOCX exercise preview bytes and download behaviour.

## Spreadsheets

`sample.xlsx` has a "Notes" sheet first and a "Tasks" sheet with titles, statuses, start and due
dates and tags, so the import test exercises choosing a sheet. It was written with `exceljs`
(apps/api's dependency); edit it with any spreadsheet tool if the import test needs more columns.

## Imports

`imports/` holds one small sample export per import source, driven through the real wizard by
`import-sources.spec.ts` and `apps/api/src/modules/imports/csv/derive.test.ts`: `trello-board.json` (a Trello board export with a closed list),
`kanera-board.json` (the seeded "Mobile Experience" board exported and trimmed to six cards,
attachments removed, so its members match seed users), `cards.csv`, `azure-devops.csv`, `clickup.csv` (service CSV exports) and
`github-project.tsv` (a GitHub project view export). The others are hand-written with made-up content;
the tests assert specific titles and dates, so update the spec alongside any edit.
