import { Types } from 'mongoose';

/**
 * Modèle Mongoose en mémoire, pour les tests et `npm run start:mem`.
 * Couvre seulement ce que l'application utilise : égalité, $in, $or, $regex,
 * $gte/$lte, $inc (upsert), tri, skip/limit, countDocuments.
 */
type Query = Record<string, any>;

const get = (doc: any, path: string) => path.split('.').reduce((v, k) => (v == null ? v : v[k]), doc);

const same = (a: any, b: any) => {
  if (a instanceof Types.ObjectId || b instanceof Types.ObjectId) return String(a) === String(b);
  if (a instanceof Date && b instanceof Date) return a.getTime() === b.getTime();
  return a === b;
};

function matchValue(value: any, cond: any): boolean {
  if (Array.isArray(value) && (typeof cond !== 'object' || cond instanceof Types.ObjectId)) return value.some((v) => same(v, cond));
  if (cond instanceof RegExp) return typeof value === 'string' && cond.test(value);
  if (cond && typeof cond === 'object' && !(cond instanceof Types.ObjectId) && !(cond instanceof Date)) {
    return Object.entries(cond).every(([op, arg]: [string, any]) => {
      switch (op) {
        case '$in': return arg.some((x: any) => same(value, x));
        case '$ne': return !same(value, arg);
        case '$gte': return value != null && value >= arg;
        case '$lte': return value != null && value <= arg;
        case '$lt': return value != null && value < arg;
        case '$gt': return value != null && value > arg;
        case '$exists': return (value !== undefined && value !== null) === !!arg;
        case '$regex': return typeof value === 'string' && new RegExp(arg, cond.$options).test(value);
        case '$options': return true;
        default: throw new Error(`FakeModel: opérateur non géré ${op}`);
      }
    });
  }
  return same(value, cond);
}

export function matches(doc: any, q: Query = {}): boolean {
  return Object.entries(q).every(([k, cond]) => {
    if (k === '$or') return (cond as Query[]).some((sub) => matches(doc, sub));
    if (k === '$and') return (cond as Query[]).every((sub) => matches(doc, sub));
    return matchValue(get(doc, k), cond);
  });
}

class FakeQuery<R> {
  private sortSpec: Record<string, 1 | -1> = {};
  private skipN = 0;
  private limitN = 0;
  constructor(private readonly run: () => R) {}
  sort(spec: Record<string, 1 | -1>) { this.sortSpec = spec; return this; }
  skip(n: number) { this.skipN = n; return this; }
  limit(n: number) { this.limitN = n; return this; }
  lean() { return this; }
  select(_spec: string) { return this; }
  async exec(): Promise<R> {
    let r: any = this.run();
    if (Array.isArray(r)) {
      const entries = Object.entries(this.sortSpec);
      if (entries.length) {
        r = [...r].sort((a, b) => {
          for (const [k, dir] of entries) {
            const x = get(a, k), y = get(b, k);
            if (x < y) return -dir;
            if (x > y) return dir;
          }
          return 0;
        });
      }
      r = r.slice(this.skipN, this.limitN ? this.skipN + this.limitN : undefined);
    }
    return r;
  }
  then<T>(resolve: (v: R) => T, reject?: (e: unknown) => T) { return this.exec().then(resolve, reject); }
}

export class FakeModel<T extends Record<string, any>> {
  docs: any[] = [];
  private seq = 0;

  /** Valeurs par défaut du schéma (comme Mongoose). */
  constructor(private readonly defaults: Partial<T> | (() => Partial<T>) = {}) {}

  private hydrate(data: Partial<T>) {
    const defaults = typeof this.defaults === 'function' ? this.defaults() : structuredClone(this.defaults);
    // Horodatage strictement croissant pour un tri stable.
    const createdAt = new Date(Date.now() + this.seq++);
    const doc: any = { _id: new Types.ObjectId(), createdAt, updatedAt: createdAt, ...defaults, ...data };
    doc.save = async () => {
      // Comme Mongoose : « undefined » efface la valeur, et un champ obligatoire effacé fait échouer l'enregistrement.
      const erased = Object.keys(doc).filter((k) => doc[k] === undefined);
      if (erased.length) throw new Error(`FakeModel : validation refusée, champ(s) effacé(s) : ${erased.join(', ')}`);
      doc.updatedAt = new Date();
      return doc;
    };
    doc.toObject = () => ({ ...doc });
    return doc;
  }

  findOne(q: Query) { return new FakeQuery(() => this.docs.find((d) => matches(d, q)) ?? null); }

  findById(id: unknown) { return new FakeQuery(() => this.docs.find((d) => String(d._id) === String(id)) ?? null); }

  find(q: Query = {}) { return new FakeQuery(() => this.docs.filter((d) => matches(d, q))); }

  countDocuments(q: Query = {}) { return new FakeQuery(() => this.docs.filter((d) => matches(d, q)).length); }

  /** $inc, $set et $setOnInsert avec upsert — suffisant pour les compteurs et les codes. */
  findOneAndUpdate(q: Query, update: { $inc?: Record<string, number>; $setOnInsert?: Record<string, unknown>; $push?: Record<string, { $each: unknown[]; $slice: number }> }, opts: { upsert?: boolean; new?: boolean } = {}) {
    return new FakeQuery(() => {
      let doc = this.docs.find((d) => matches(d, q));
      if (!doc && opts.upsert) {
        doc = this.hydrate({ ...q, ...(update.$setOnInsert ?? {}) } as unknown as Partial<T>);
        this.docs.push(doc);
      }
      if (doc && update.$inc) for (const [k, v] of Object.entries(update.$inc)) doc[k] = (doc[k] ?? 0) + v;
      if (doc && (update as any).$set) Object.assign(doc, (update as any).$set);
      if (doc && update.$push) for (const [k, v] of Object.entries(update.$push)) doc[k] = [...(doc[k] ?? []), ...v.$each].slice(v.$slice);
      return doc ?? null;
    });
  }

  updateOne(q: Query, update: { $set?: Record<string, unknown>; $unset?: Record<string, unknown>; $inc?: Record<string, number> }) {
    return new FakeQuery(() => {
      const doc = this.docs.find((d) => matches(d, q));
      if (doc && update.$set) Object.assign(doc, update.$set);
      if (doc && update.$unset) for (const k of Object.keys(update.$unset)) delete doc[k];
      if (doc && update.$inc) for (const [k, v] of Object.entries(update.$inc)) doc[k] = (doc[k] ?? 0) + v;
      return { matchedCount: doc ? 1 : 0, modifiedCount: doc ? 1 : 0 };
    });
  }

  deleteOne(q: Query) {
    return new FakeQuery(() => {
      const i = this.docs.findIndex((d) => matches(d, q));
      if (i >= 0) this.docs.splice(i, 1);
      return { deletedCount: i >= 0 ? 1 : 0 };
    });
  }

  deleteMany(q: Query) {
    return new FakeQuery(() => {
      const before = this.docs.length;
      this.docs = this.docs.filter((d) => !matches(d, q));
      return { deletedCount: before - this.docs.length };
    });
  }

  /** Pas d'Atlas Search en mémoire : $vectorSearch échoue, comme sur un MongoDB local. */
  aggregate(_pipeline: unknown[]) {
    return new FakeQuery<any[]>(() => {
      throw new Error('$vectorSearch non disponible (FakeModel)');
    });
  }

  async create(data: Partial<T>) {
    const doc = this.hydrate(data);
    this.docs.push(doc);
    return doc;
  }
}
