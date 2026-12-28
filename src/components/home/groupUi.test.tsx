import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { MemberAvatar } from './groupUi';

describe('account avatar rendering', () => {
  it('derives the fallback avatar from the current display name', () => {
    const before = renderToStaticMarkup(createElement(MemberAvatar, { name: 'Old Name', size: 44 }));
    const after = renderToStaticMarkup(createElement(MemberAvatar, { name: 'New Name', size: 44 }));

    expect(before).toContain('aria-label="Old Name"');
    expect(before).toContain('>ON<');
    expect(after).toContain('aria-label="New Name"');
    expect(after).toContain('>NN<');
    expect(after).not.toContain('aria-label="Old Name"');
  });
});
