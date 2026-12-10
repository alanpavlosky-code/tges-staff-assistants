// Reads the Staff Access Google Sheet and answers "is this email active?".
// The answer is remembered for a short time (default 60 seconds) so pages stay fast;
// a change in the sheet takes effect within that time.

export function normalizeEmail(email) {
  return String(email || '').trim().toLowerCase();
}

function isYes(value) {
  return String(value || '').trim().toLowerCase() === 'yes';
}

// rows: array of arrays from the Sheets API. Finds the header row by name,
// so the columns can be in any order as long as they are titled Email, Name, Active.
export function parseStaffRows(rows) {
  const staff = new Map();
  if (!Array.isArray(rows) || rows.length === 0) return staff;

  const headerIndex = rows.findIndex((row) =>
    (row || []).some((cell) => String(cell).trim().toLowerCase() === 'email'),
  );
  if (headerIndex === -1) {
    throw new Error('Staff Access Sheet has no "Email" column header');
  }
  const header = rows[headerIndex].map((c) => String(c).trim().toLowerCase());
  const emailCol = header.indexOf('email');
  const nameCol = header.indexOf('name');
  const activeCol = header.findIndex((h) => h === 'active' || h.startsWith('active'));
  if (activeCol === -1) {
    throw new Error('Staff Access Sheet has no "Active" column header');
  }

  for (const row of rows.slice(headerIndex + 1)) {
    const email = normalizeEmail(row?.[emailCol]);
    if (!email || !email.includes('@')) continue;
    const entry = {
      email,
      name: nameCol === -1 ? '' : String(row?.[nameCol] || '').trim(),
      active: isYes(row?.[activeCol]),
    };
    // If an email appears twice, it only counts as active if every row says Yes.
    const existing = staff.get(email);
    staff.set(email, existing ? { ...entry, active: existing.active && entry.active } : entry);
  }
  return staff;
}

export class StaffAccess {
  constructor({ sheets, sheetId, range, cacheSeconds }) {
    this.sheets = sheets;
    this.sheetId = sheetId;
    this.range = range;
    this.cacheMs = cacheSeconds * 1000;
    this.cache = null;
    this.cachedAt = 0;
    this.inflight = null;
  }

  async load() {
    const res = await this.sheets.spreadsheets.values.get({
      spreadsheetId: this.sheetId,
      range: this.range,
    });
    return parseStaffRows(res.data.values || []);
  }

  async getStaff() {
    const fresh = this.cache && Date.now() - this.cachedAt < this.cacheMs;
    if (fresh) return this.cache;
    if (!this.inflight) {
      this.inflight = this.load()
        .then((staff) => {
          this.cache = staff;
          this.cachedAt = Date.now();
          return staff;
        })
        .finally(() => {
          this.inflight = null;
        });
    }
    return this.inflight;
  }

  // Returns the staff entry if active, otherwise null.
  // If the sheet can't be read, this throws, and the request is refused (fail closed).
  async check(email) {
    const staff = await this.getStaff();
    const entry = staff.get(normalizeEmail(email));
    return entry && entry.active ? entry : null;
  }
}
