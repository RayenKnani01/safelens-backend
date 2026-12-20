import { Types } from 'mongoose';

/** Modèle Mongoose en mémoire (seulement les méthodes utilisées par UsersService). */
export class FakeModel<T extends Record<string, any>> {
  docs: any[] = [];

  /** Valeurs par défaut du schéma (comme Mongoose). */
  constructor(private readonly defaults: Partial<T> = {}) {}

  private match(q: Record<string, any>) {
    return (d: any) => Object.entries(q).every(([k, v]) => d[k] === v);
  }

  private wrap<R>(value: R) {
    return { exec: async () => value, sort: () => ({ exec: async () => value }) };
  }

  private hydrate(data: Partial<T>) {
    const doc: any = { _id: new Types.ObjectId(), createdAt: new Date(), ...this.defaults, ...data };
    doc.save = async () => doc;
    return doc;
  }

  findOne(q: Record<string, any>) {
    return this.wrap(this.docs.find(this.match(q)) ?? null);
  }

  findById(id: string) {
    return this.wrap(this.docs.find((d) => String(d._id) === String(id)) ?? null);
  }

  find(q: Record<string, any> = {}) {
    return this.wrap(this.docs.filter(this.match(q)));
  }

  async create(data: Partial<T>) {
    const doc = this.hydrate(data);
    this.docs.push(doc);
    return doc;
  }
}
