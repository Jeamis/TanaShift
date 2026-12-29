import * as XLSX from 'xlsx';
import { computeSessionMetrics, formatMsAsShortDuration, getStatusLabel } from '../../shared/shiftMath.ts';
import { formatTanaDateTime, formatTanaTimeOnly } from './time.ts';
import type { SessionHistoryItem } from '../../shared/types.ts';

function sanitizeFormulaCell(value: string): string {
  if (!value) return '';
  const first = value[0];
  if (first === '=' || first === '+' || first === '-' || first === '@' || first === '\t' || first === '\r') {
    return `'${value}`;
  }
  return value;
}

function csvEscape(value: string | number): string {
  const str = typeof value === 'number' ? String(value) : sanitizeFormulaCell(value);
  if (/[;"\r\n]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

function buildExportTables(items: SessionHistoryItem[], nowMs: number) {
  const sessionRows = items.map((item) => {
    const s = item.session;
    const m = computeSessionMetrics(s, nowMs);
    const pausesDetail = s.breaks
      .map(
        (b) =>
          `${b.type === 'pause' ? 'Pause' : 'Déjeuner'} ${formatTanaTimeOnly(b.startAt)}-${
            b.endAt ? formatTanaTimeOnly(b.endAt) : 'en cours'
          }`
      )
      .join(' | ');

    return {
      'Date de shift': s.shiftDate,
      VA: s.userName,
      Shift: s.shiftType === 'nuit' ? 'Nuit' : 'Jour',
      'Statut': getStatusLabel(s.status),
      'Début prévu': s.plannedStart,
      'Début réel (Tana)': formatTanaDateTime(s.startAt),
      'Fin réelle (Tana)': s.endAt ? formatTanaDateTime(s.endAt) : 'En cours',
      'Pauses & reprises': pausesDetail || 'Aucune',
      'Temps travaillé (min)': Math.round(m.workedMs / 60_000),
      'Temps travaillé': formatMsAsShortDuration(m.workedMs),
      'Pause (min)': Math.round(m.pauseTotalMs / 60_000),
      'Dépassement pause (min)': Math.round(m.pauseOverrunMs / 60_000),
      'Déjeuner (min)': Math.round(m.lunchTotalMs / 60_000),
      'Dépassement déjeuner (min)': Math.round(m.lunchOverrunMs / 60_000),
      'Heures sup. (min)': Math.round(m.overtimeMs / 60_000),
      'Comptes créés': item.accountsCount,
      'Doublons': item.duplicateAccountsCount,
      'Posts faits': item.postsCount,
      'Résumé fin de shift': s.feedback?.summary ?? '',
      'Difficultés': s.feedback?.difficulties ?? '',
      'Commentaire': s.feedback?.comment ?? '',
      'Corrections admin': s.corrections.length,
    };
  });

  const accountRows = items.flatMap((item) =>
    item.accounts.map((a) => ({
      'Date de shift': a.shiftDate,
      'Heure (Tana)': formatTanaTimeOnly(a.createdAt),
      VA: a.userName,
      Username: a.username,
      Plateforme: a.platform || '',
      Doublon: a.isDuplicate ? `Oui (${a.duplicateCount ?? 2}x)` : 'Non',
      'Premier créateur': a.firstCreatedBy ?? '',
    }))
  );

  const postRows = items.flatMap((item) =>
    item.posts.map((p) => ({
      'Date de shift': p.shiftDate,
      'Heure (Tana)': formatTanaTimeOnly(p.createdAt),
      VA: p.userName,
      Nombre: p.count,
      'Compte concerné': p.accountUsername,
      Plateforme: p.platform || '',
      Lien: p.link || '',
    }))
  );

  return { sessionRows, accountRows, postRows };
}

function triggerDownload(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function exportHistoryToCsv(
  items: SessionHistoryItem[],
  nowMs: number,
  filenameBase: string
): void {
  const { sessionRows } = buildExportTables(items, nowMs);
  if (sessionRows.length === 0) return;

  const headers = Object.keys(sessionRows[0]) as Array<keyof (typeof sessionRows)[number]>;
  const lines = [
    headers.map((h) => csvEscape(h)).join(';'),
    ...sessionRows.map((row) => headers.map((h) => csvEscape(row[h])).join(';')),
  ];
  // UTF-8 BOM ensures Excel in French opens accents properly
  const blob = new Blob([`\uFEFF${lines.join('\r\n')}`], {
    type: 'text/csv;charset=utf-8;',
  });
  triggerDownload(blob, `${filenameBase}.csv`);
}

export function exportHistoryToExcel(
  items: SessionHistoryItem[],
  nowMs: number,
  filenameBase: string
): void {
  const { sessionRows, accountRows, postRows } = buildExportTables(items, nowMs);
  const wb = XLSX.utils.book_new();

  const safeSessionRows = sessionRows.map((row) => {
    const clean: Record<string, string | number> = {};
    for (const [k, v] of Object.entries(row)) {
      clean[k] = typeof v === 'string' ? sanitizeFormulaCell(v) : v;
    }
    return clean;
  });

  const safeAccountRows = accountRows.map((row) => {
    const clean: Record<string, string | number> = {};
    for (const [k, v] of Object.entries(row)) {
      clean[k] = typeof v === 'string' ? sanitizeFormulaCell(v) : v;
    }
    return clean;
  });

  const safePostRows = postRows.map((row) => {
    const clean: Record<string, string | number> = {};
    for (const [k, v] of Object.entries(row)) {
      clean[k] = typeof v === 'string' ? sanitizeFormulaCell(v) : v;
    }
    return clean;
  });

  const wsSessions = XLSX.utils.json_to_sheet(
    safeSessionRows.length > 0 ? safeSessionRows : [{ Info: 'Aucune session sur cette période' }]
  );
  const wsAccounts = XLSX.utils.json_to_sheet(
    safeAccountRows.length > 0 ? safeAccountRows : [{ Info: 'Aucun compte créé sur cette période' }]
  );
  const wsPosts = XLSX.utils.json_to_sheet(
    safePostRows.length > 0 ? safePostRows : [{ Info: 'Aucun post saisi sur cette période' }]
  );

  XLSX.utils.book_append_sheet(wb, wsSessions, 'Bilan sessions');
  XLSX.utils.book_append_sheet(wb, wsAccounts, 'Comptes créés');
  XLSX.utils.book_append_sheet(wb, wsPosts, 'Posts faits');

  const out = XLSX.write(wb, { bookType: 'xlsx', type: 'array' });
  const blob = new Blob([out], {
    type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  });
  triggerDownload(blob, `${filenameBase}.xlsx`);
}
