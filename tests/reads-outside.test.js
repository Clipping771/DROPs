'use strict';
// The owner asked DROPs what a virus had done to the PC. Full auto refused five commands that only read, with the words "writes or
// deletes files outside the project folder", and the model told them that it lives in a sandbox and can do nothing.
const test = require('node:test'), assert = require('node:assert/strict');
const { assessCommand } = require('../src/main/shell');
const ROOT = process.platform === 'win32' ? 'C:\\TEST\\Simple' : '/home/me/simple';
const risky = (cmd) => assessCommand(cmd, ROOT).dangerous;
const DIR = "$d='C:\\Users\\me\\AppData\\Local\\Updates'; ";

test('commands that only read outside the project run: the ones a real chat was refused', () => {
  for (const cmd of [
    `Get-CimInstance Win32_Process -Filter "ProcessId=8264" | Select-Object ProcessId, Name | Format-List; "--- search ---"; Get-ChildItem 'C:\\Users\\me\\AppData\\Local\\Updates' -Recurse -ErrorAction SilentlyContinue | Where-Object { $_.Name -match 'nsudo|\\.exe$|\\.bat$' } | Select-Object FullName, Length | Format-Table -AutoSize; where.exe NSudo 2>$null; Get-ChildItem C:\\Windows\\System32 -Filter 'NSudo*'`,
    `"--- Defender ---"; sc.exe query WinDefend; Get-ItemProperty 'HKLM:\\SOFTWARE\\Microsoft\\Windows Defender\\Exclusions\\Paths' -ErrorAction SilentlyContinue | Format-List`,
    `${DIR}Get-Content "$d\\import.reg" -ErrorAction SilentlyContinue | Select-Object -Skip 110 -First 40; schtasks /query /fo csv 2>$null | Select-String -Pattern 'Updates|update' | Select-Object -First 20`,
    `${DIR}Select-String -Path "$d\\*" -Pattern 'mouse|schtasks /create|reg add.*Run|del ' | Select-Object -First 40 LineNumber, Line | Format-Table -AutoSize -Wrap`,
  ]) assert.equal(risky(cmd), false, cmd);
});

test('what changes something outside the project is still refused, also hidden among commands that read', () => {
  for (const cmd of [
    `${DIR}Get-Content "$d\\a.txt"; Remove-Item 'C:\\Users\\me\\a.txt'`, `Get-Content 'C:\\Users\\me\\a.txt' > C:\\Users\\me\\b.txt`, `Get-Content 'C:\\Users\\me\\a.txt' | Out-File C:\\Users\\me\\b.txt`,
    `Get-ChildItem 'C:\\Users\\me' | ForEach-Object { Remove-Item 'C:\\Users\\me\\x' }`, `Get-ChildItem 'C:\\Users\\me' | Where-Object { $(Remove-Item 'C:\\Users\\me\\x') }`, `Get-Content "C:\\Users\\me\\$(Remove-Item 'C:\\Users\\me\\x')"`,
    `Get-Content 'C:\\Users\\me\\a.txt' (Remove-Item 'C:\\Users\\me\\x')`, `Get-Content 'C:\\Users\\me\\a.txt'\nRemove-Item 'C:\\Users\\me\\x'`, `Get-Content ‘C:\\Users\\me\\a’; Remove-Item 'C:\\Users\\me\\x' ’`,
    `Select-String -Path 'C:\\a.txt' -Pattern 'x'; schtasks /create /tn 'x' /tr 'y'`, `Select-String -Path 'C:\\a.txt' -Pattern "$(reg add HKCU\\x)"`, `Get-Content 'C:\\Users\\me\\.ssh\\id_rsa'`,
    `Get-Content 'C:\\Users\\me\\a.txt' & del C:\\Users\\me\\x`, `"a" ; move C:\\Users\\me\\a C:\\Users\\me\\b`,
  ]) assert.equal(risky(cmd), true, cmd);
});

test('a member that a pipe calls, and a service that is changed, count as no reading', () => {
  const { onlyReads } = require('../src/main/shell');
  for (const cmd of ["Get-Item 'C:\\a' | ForEach-Object Delete", "Get-Item 'C:\\a' | ForEach-Object { $_.Delete() }", 'sc.exe delete WinDefend', 'sc.exe config x start= disabled', "schtasks /delete /tn 'x'", "schtasks /query; schtasks /end /tn 'x'", "$env:PATH = 'x'", "Get-Content 'a", 'Get-Process | Stop-Process', "sc 'C:\\a' 'text'"]) assert.equal(onlyReads(cmd), false, cmd);
});
