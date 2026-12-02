type Reference = {
  id: string;
  url: string;
  kind: string;
  gx: number;
  gy: number;
  approved?: boolean | number;
};

export function approvedStyleboardMarkdown(board: string, items: Reference[]): string {
  const references = board === 'styleboard'
    ? items.filter(item => item.approved && /^https?:\/\//i.test(item.url))
      .sort((a, b) => a.gy - b.gy || a.gx - b.gx || a.id.localeCompare(b.id))
    : [];
  const lines = ['# Styleboard design references', '', 'Approved references ordered from top to bottom, then left to right.', ''];
  references.forEach((item, index) => {
    let host = 'Reference';
    try { host = new URL(item.url).hostname; } catch {}
    lines.push(`## ${index + 1}. ${host}`, '', `- Type: ${item.kind}`, `- Position: ${item.gx}, ${item.gy}`, `- URL: <${item.url}>`);
    if (item.kind === 'image') lines.push('', `![${host}](<${item.url}>)`);
    lines.push('');
  });
  return lines.join('\n');
}
