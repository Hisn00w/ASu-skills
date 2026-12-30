import assert from 'node:assert/strict';
import test from 'node:test';

import { apply } from '../lib/index.js';

test('reports rejected loader creation promises', async () => {
  const errors = [];
  const originalError = console.error;
  let cleanup;

  console.error = (...args) => errors.push(args);
  try {
    const ctx = {
      effect(effect) {
        cleanup = effect();
      },
      loader: {
        create: async () => {
          throw new Error('loader unavailable');
        },
        remove() {},
      },
    };

    apply(ctx);
    await new Promise((resolve) => setImmediate(resolve));

    assert.equal(errors.length, 1);
    assert.match(errors[0][0], /Failed to load @deepseek-ai\/dsh-skill-filesystem for asu-skills/);
    assert.equal(errors[0][1].message, 'loader unavailable');
  } finally {
    cleanup?.();
    console.error = originalError;
  }
});

function install(loader) {
  let cleanup;
  const ctx = {
    loader,
    effect(setup) { cleanup = setup(); },
  };
  apply(ctx);
  return { ctx, cleanup };
}

test('unloads a pending entry through the loader that created it', async () => {
  const pending = Promise.withResolvers();
  const removed = [];
  const { ctx, cleanup } = install({
    create: () => pending.promise,
    remove: (id) => removed.push(['original', id]),
  });

  cleanup();
  ctx.loader = { remove: (id) => removed.push(['replacement', id]) };
  pending.resolve('late-entry');
  await new Promise((resolve) => setImmediate(resolve));

  assert.deepEqual(removed, [['original', 'late-entry']]);
});

test('removing a registered entry is idempotent even if removal throws', async (t) => {
  const failure = new Error('cannot resolve entry');
  const log = t.mock.method(console, 'error', () => {});
  const remove = t.mock.fn(() => { throw failure; });
  const { cleanup } = install({ create: async () => 'entry', remove });
  await new Promise((resolve) => setImmediate(resolve));

  cleanup();
  cleanup();

  assert.equal(remove.mock.callCount(), 1);
  assert.deepEqual(remove.mock.calls[0].arguments, ['entry']);
  assert.equal(log.mock.callCount(), 1);
  assert.match(log.mock.calls[0].arguments[0], /Failed to unload/);
  assert.equal(log.mock.calls[0].arguments[1], failure);
});

test('reports a rejected removal after disposal during creation', async (t) => {
  const failure = new Error('removal failed');
  const log = t.mock.method(console, 'error', () => {});
  const { cleanup } = install({
    create: async () => 'entry',
    remove: async () => { throw failure; },
  });

  cleanup();
  await new Promise((resolve) => setImmediate(resolve));

  assert.equal(log.mock.callCount(), 1);
  assert.match(log.mock.calls[0].arguments[0], /Failed to unload/);
  assert.equal(log.mock.calls[0].arguments[1], failure);
});
