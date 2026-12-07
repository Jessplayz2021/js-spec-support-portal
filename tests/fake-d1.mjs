// A fake Cloudflare D1 for tests: the same API the portal uses (prepare, bind, first, all, run,
// raw, batch, exec), backed by an in-memory SQLite database from Node's built-in node:sqlite.
// D1 is SQLite too, so SQL, constraints, foreign keys and triggers behave as they will in
// Cloudflare. Nothing touches the disk or the network.
//
// For tests:
//   fake.log             every statement run: { sql, params }
//   fake.failWith(fn)    fn(sql, params) runs before each statement; throw to make it fail
//   fake.hang(true)      every statement waits forever (a D1 that never answers)
//   fake.sqlite          the raw database, to seed or inspect around the portal's own code
import { DatabaseSync } from 'node:sqlite';

const plain = (row) => (row ? { ...row } : row);

function toSqlite(value, index) {
  if (value === undefined) throw new TypeError(`D1_TYPE_ERROR: undefined is not supported (parameter ${index + 1})`);
  if (typeof value === 'boolean') return value ? 1 : 0;
  if (value === null || typeof value === 'number' || typeof value === 'string') return value;
  if (value instanceof ArrayBuffer) return new Uint8Array(value);
  if (ArrayBuffer.isView(value)) return new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
  throw new TypeError(`D1_TYPE_ERROR: ${typeof value} is not supported (parameter ${index + 1})`);
}

class FakeStatement {
  #d1;
  #sql;
  #params;
  constructor(d1, sql, params = []) {
    this.#d1 = d1;
    this.#sql = sql;
    this.#params = params;
  }

  bind(...values) {
    return new FakeStatement(this.#d1, this.#sql, values.map(toSqlite));
  }

  /** Runs synchronously inside batch(); the async methods below wrap it. */
  execute(mode) {
    return this.#d1.execute(this.#sql, this.#params, mode);
  }

  async first(column) {
    await this.#d1.gate();
    const rows = this.execute('all');
    const row = rows[0] ?? null;
    if (column === undefined || row === null) return row;
    if (!(column in row)) throw new Error(`D1_COLUMN_NOTFOUND: ${column}`);
    return row[column];
  }

  async all() {
    await this.#d1.gate();
    return { success: true, results: this.execute('all'), meta: {} };
  }

  async run() {
    await this.#d1.gate();
    return this.execute('run');
  }

  async raw() {
    await this.#d1.gate();
    return this.execute('all').map((row) => Object.values(row));
  }
}

export class FakeD1 {
  constructor() {
    this.sqlite = new DatabaseSync(':memory:', { enableForeignKeyConstraints: true });
    this.log = [];
    this.prepared = 0;
    this.hook = null;
    this.hanging = false;
  }

  failWith(fn) { this.hook = fn; }
  hang(on = true) { this.hanging = on; }
  gate() { return this.hanging ? new Promise(() => {}) : Promise.resolve(); }

  prepare(sql) {
    if (typeof sql !== 'string') throw new TypeError('D1: prepare needs SQL text');
    this.prepared += 1;
    return new FakeStatement(this, sql);
  }

  execute(sql, params, mode) {
    this.log.push({ sql, params: [...params] });
    if (this.hook) this.hook(sql, params);
    const stmt = this.sqlite.prepare(sql);
    if (mode === 'all') return stmt.all(...params).map(plain);
    const r = stmt.run(...params);
    return { success: true, results: [], meta: { changes: r.changes, last_row_id: Number(r.lastInsertRowid) } };
  }

  /** All or nothing, as in D1: one failing statement rolls the whole batch back. */
  async batch(statements) {
    await this.gate();
    this.sqlite.exec('BEGIN');
    try {
      const out = statements.map((s) => {
        const r = s.execute('all');
        return Array.isArray(r) ? { success: true, results: r, meta: {} } : r;
      });
      this.sqlite.exec('COMMIT');
      return out;
    } catch (err) {
      this.sqlite.exec('ROLLBACK');
      throw err;
    }
  }

  async exec(sql) {
    await this.gate();
    this.log.push({ sql, params: [] });
    if (this.hook) this.hook(sql, []);
    this.sqlite.exec(sql);
    return { count: 1, duration: 0 };
  }
}

/** A fake D1 with the switches table the kill switch reads (B1's migration makes the real one). */
export function withSwitch(portalOff) {
  const db = new FakeD1();
  db.sqlite.exec('CREATE TABLE switches (id INTEGER PRIMARY KEY, portal_off)');
  if (portalOff !== undefined) db.sqlite.prepare('INSERT INTO switches (id, portal_off) VALUES (1, ?)').run(portalOff);
  return db;
}
