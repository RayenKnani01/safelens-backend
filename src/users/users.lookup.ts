import { Types } from 'mongoose';

/** Résumé d'un utilisateur affiché dans les incidents. */
export interface UserRef {
  id: string;
  fullName: string;
}

export type UserMap = Map<string, UserRef>;

export const userRef = (map: UserMap, id: Types.ObjectId | string | null | undefined): UserRef | null => {
  if (!id) return null;
  return map.get(String(id)) ?? { id: String(id), fullName: 'Utilisateur supprimé' };
};
