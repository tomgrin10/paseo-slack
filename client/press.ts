/**
 * One row of buttons while something is being done: only the pressed one turns, the others wait. `now`: the id of the pressed
 * one. Every button that sends something gets its look from here, so an id is never shared by two that can be seen together.
 */
export const pressed = (now: string | null, id: string, disabled = false): { loading: boolean; disabled: boolean } => ({ loading: now === id, disabled: now === null ? disabled : now !== id });
