/** One display-only store per capture owner; PCM and levels never enter Studio events. */
export class AudioLevels {
  #value = { input: 0, output: 0 };
  #listeners = new Set<() => void>();
  read = () => this.#value;
  subscribe = (listener: () => void) => {
    this.#listeners.add(listener);
    return () => { this.#listeners.delete(listener); };
  };
  set(input: number, output = 0) {
    if (this.#value.input === input && this.#value.output === output) return;
    this.#value = { input, output };
    for (const listener of this.#listeners) listener();
  }
}
