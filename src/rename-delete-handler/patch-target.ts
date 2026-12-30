/**
 * @file
 *
 * Finds the object a method has to be patched on for the patch to run.
 *
 * Obsidian keeps a method such as `trashFile` on the prototype, while a plugin may wrap it by assigning to the
 * instance (`app.fileManager.trashFile = ...`). That own member calls whatever it captured when it was assigned, so a
 * patch of the prototype made AFTER it never runs. It outlives its plugin too: one that puts the original back by
 * assigning it leaves an own member behind until Obsidian restarts.
 *
 * Always patching the instance would do the same to others: this plugin's own member would hide every later patch of
 * the prototype, and the resource lock of `@mnaoumov/obsidian-lib` makes those. So the patch goes where the method
 * already is, which hides nothing that was not hidden before.
 */

/**
 * Finds the object that holds the method a call on the instance runs.
 *
 * @typeParam T - The type that declares the method.
 * @param instance - The live object the method is called on.
 * @param prototype - The prototype that declares the method.
 * @param methodName - The method to patch.
 * @returns The instance when it has a member of its own under that name, and the prototype otherwise.
 */
export function getPatchTarget<T extends object>(instance: T, prototype: T, methodName: keyof T): T {
  return Object.hasOwn(instance, methodName) ? instance : prototype;
}
