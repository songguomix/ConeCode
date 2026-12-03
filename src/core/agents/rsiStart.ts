/** File-based verification only needs a model and an idle conversation. */
export function rsiCanStart(hasModel: boolean, running: boolean): boolean {
  return hasModel && !running;
}
