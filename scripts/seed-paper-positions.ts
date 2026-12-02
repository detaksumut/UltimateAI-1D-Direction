import fs from 'fs';
import path from 'path';
import { syncPaperPositions } from '../localDb';
import type { PaperPosition } from '../src/lib/paperTrading';

const BACKUP_ROOT = 'D:\\Temp\\opencode\\paper-backup';

function latestBackupDir(): string | null {
  if (!fs.existsSync(BACKUP_ROOT)) return null;
  const dirs = fs
    .readdirSync(BACKUP_ROOT, { withFileTypes: true })
    .filter((d) => d.isDirectory())
    .map((d) => d.name)
    .sort();
  return dirs.length ? path.join(BACKUP_ROOT, dirs[dirs.length - 1]) : null;
}

function readJsonArray(file: string): PaperPosition[] {
  if (!fs.existsSync(file)) return [];
  try {
    const text = fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '');
    const parsed = JSON.parse(text);
    return Array.isArray(parsed) ? (parsed as PaperPosition[]) : [];
  } catch {
    return [];
  }
}

const dir = latestBackupDir();
if (!dir) {
  console.error('Backup folder not found:', BACKUP_ROOT);
  process.exit(1);
}

const obsBtc = readJsonArray(path.join(dir, 'OBS_FINAL_paperPositions_BTCUSDT.json'));
const edgeBtc = readJsonArray(path.join(dir, 'EDGE_paperPositions_BTCUSDT.json'));
const edgeXau = readJsonArray(path.join(dir, 'EDGE_paperPositions_XAUUSD.json'));

const mergedBtc = syncPaperPositions('BTCUSDT', [...obsBtc, ...edgeBtc]);
const mergedXau = syncPaperPositions('XAUUSD', edgeXau);

console.log(`Seed source: ${dir}`);
console.log(`BTCUSDT -> ${mergedBtc.length} positions (from OBS ${obsBtc.length} + EDGE ${edgeBtc.length})`);
console.log(`XAUUSD  -> ${mergedXau.length} positions (from EDGE ${edgeXau.length})`);
