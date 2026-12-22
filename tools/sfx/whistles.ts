import type { MatchEvent } from '../../src/game/match';
/** The referee's whistle the match screen blows for an event (for the demo's log). */
export function whistleKind(e: MatchEvent): string | null {
  switch (e.type) {
    case 'foul': case 'offside': case 'kickoff': return 'whistle';
    case 'halftime': case 'extratime': case 'shootout': return 'whistle.long';
    case 'fulltime': return 'whistle.end';
    default: return null;
  }
}
