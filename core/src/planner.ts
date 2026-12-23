// null is a confirmed absence. Skips and first enrollment have distinct states.
export interface FileVersion {
  blob: string;
  executable: boolean;
}
type Observation = FileVersion | null;
export interface Inventory {
  base: Observation | 'unknown';
  local: Observation | 'unavailable';
  remote: Observation | 'unavailable';
  sensitive: boolean;
}

export type Plan =
  | 'skip'
  | 'agree'
  | 'enroll'
  | 'conflict'
  | 'review-removal'
  | 'review-change'
  | 'publish'
  | 'receive';

function same(a: Observation, b: Observation): boolean {
  return a?.blob === b?.blob && a?.executable === b?.executable;
}

function firstSync(a: Observation, b: Observation): Plan {
  if (a && b && !same(a, b)) return 'conflict';
  return 'enroll';
}

function changed(local: Observation, remote: Observation, base: Observation): Plan {
  if (!same(local, base) && !same(remote, base)) return 'conflict';
  if (base && (!local || !remote)) return 'review-removal';
  return same(local, base) ? 'receive' : 'publish';
}

function review(plan: Plan, sensitive: boolean): Plan {
  if (sensitive && (plan === 'receive' || plan === 'publish')) return 'review-change';
  return plan;
}

export function planFile({ base, local, remote, sensitive }: Inventory): Plan {
  if (local === 'unavailable' || remote === 'unavailable') return 'skip';
  if (base === 'unknown') return firstSync(local, remote);
  if (base && !local && !remote) return 'review-removal';
  if (same(local, remote)) return 'agree';
  return review(changed(local, remote, base), sensitive);
}
