// @policy-table
interface NativeConnectionTask { setRequired(required: boolean): void }

const owners = new Set<object>();

// A receiver and its control socket may end in either order.
export function setConnectionTaskRequired(owner: object, required: boolean) {
const task = (globalThis as typeof globalThis & { ZTermConnectionTask?: NativeConnectionTask }).ZTermConnectionTask;
return (!task) ? (() => { return; })() : (() => {
const before = owners.size;
((required) ? (() => { owners.add(owner); })() : (() => { owners.delete(owner); })());
((Boolean(before) !== Boolean(owners.size)) ? (() => { task.setRequired(owners.size > 0); })() : undefined);
})();
}
