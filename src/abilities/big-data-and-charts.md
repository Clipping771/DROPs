---
title: work with large tables (CSV, Excel, Parquet, millions of rows) and draw charts
words: data csv excel parquet sql table analysis statistics chart graph report duckdb pandas rows dataset
when: \b(?:csv|parquet|dataset|data ?set|excel|xlsx|spreadsheet)\b[^.\n]{0,50}\b(?:analy[sz]e|analysis|chart|graph|report|summary|clean|million|insight|dekho|ber koro)\b|\b(?:analy[sz]e|chart|graph|clean|summari[sz]e)\b[^.\n]{0,40}\b(?:csv|parquet|data ?set|excel|xlsx|sales|data)\b
not: \b(?:chart component|recharts|chart\.js)\b
---
Never read a big table into the chat. DuckDB asks questions of files directly, millions of rows in seconds: uv run --no-project --python 3.12 --with duckdb --with pandas --with openpyxl --with matplotlib python ask.py
import duckdb; q = lambda s: print(duckdb.sql(s))
q("describe select * from 'sales.csv'"); q("summarize select * from 'sales.csv'")   # columns, types, empty values, smallest and largest. Look at this first
q("select month, sum(amount) from 'sales.csv' group by 1 order by 1")   also 'data/*.parquet', read_xlsx('a.xlsx'), and copy (...) to 'out.parquet'
Before any result: count rows, duplicates, empty values, dates that did not parse, numbers stored as text (1,200 or Bangla digits). Say what you left out and how many.
Charts with matplotlib (matplotlib.use('Agg'); fig.savefig('c.png', dpi=150, bbox_inches='tight')): the title says the finding, units at the axes, bars start at 0, no pie with more than 4 parts. Bangla in a chart: font.family 'Nirmala UI'.
Check: work out one total in a second way (another query or by hand on a few rows), look at every chart with read_file, and write only what a printed number shows.
