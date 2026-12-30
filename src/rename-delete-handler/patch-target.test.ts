import {
  describe,
  expect,
  it
} from 'vitest';

import { getPatchTarget } from './patch-target.ts';

class Greeter {
  public greet(): string {
    return 'original';
  }
}

describe('getPatchTarget', () => {
  it('should answer the prototype when nothing on the instance hides it', () => {
    expect(getPatchTarget(new Greeter(), Greeter.prototype, 'greet')).toBe(Greeter.prototype);
  });

  it('should answer the instance once another plugin has assigned the method to it', () => {
    const greeter = new Greeter();
    greeter.greet = (): string => 'wrapped';

    expect(getPatchTarget(greeter, Greeter.prototype, 'greet')).toBe(greeter);
  });
});
