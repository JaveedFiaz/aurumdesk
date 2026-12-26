import { readFile } from 'node:fs/promises';
import type { Config } from '../config.js';
import { linkToken } from './link.js';

const MARK = '#---- AurumDesk ----';
const HEAD = ['@echo off', 'title AurumDesk: Exness prices', 'set "AURUM_FILE=%~f0"',
  `powershell -NoProfile -ExecutionPolicy Bypass -Command "$t=[IO.File]::ReadAllText($env:AURUM_FILE); Invoke-Expression $t.Substring($t.LastIndexOf('${MARK}'))"`, 'pause', 'exit /b'];
const load = (name: string) => readFile(new URL(`../../../../bridge/${name}`, import.meta.url), 'utf8');

/** One file for the owner's PC, ready to open: the address of this agent, the key for delivering prices, and the program. */
export async function priceProgram(config: Config): Promise<string> {
  const [script, program] = await Promise.all([load('exness.ps1'), load('exness_prices.py')]);
  const body = script.replace('__URL__', () => config.address).replace('__TOKEN__', () => linkToken(config)).replace('__PROGRAM__', () => program.trimEnd());
  return [...HEAD, MARK, body].join('\n').replaceAll('\r', '').replaceAll('\n', '\r\n');
}
