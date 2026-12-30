/** In place of `elkjs`, which the build leaves out (build.mjs): a diagram that asks for this layout says so. */
export default class NoElk {
  constructor() { throw new Error('The “elk” layout isn’t part of this app: take out “layout: elk” to draw it.'); }
}
