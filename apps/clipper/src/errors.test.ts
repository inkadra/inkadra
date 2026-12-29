// SPDX-License-Identifier: MPL-2.0
import { describe, expect, it } from 'vitest';
import { ClipperError, errorMessageKey, serializeError } from './errors.ts';

describe('ClipperError', () => {
  it('defaults message to kind and keeps optional details', () => {
    const basic = new ClipperError('offline');
    expect(basic).toBeInstanceOf(Error);
    expect(basic.name).toBe('ClipperError');
    expect(basic.kind).toBe('offline');
    expect(basic.message).toBe('offline');
    expect(basic.status).toBeUndefined();
    expect(basic.reason).toBeUndefined();
    expect(basic.uploadMaxBytes).toBeUndefined();

    const detailed = new ClipperError('too_large', 'File exceeds limit', {
      status: 413,
      reason: 'limit',
      uploadMaxBytes: 10_485_760,
    });
    expect(detailed.message).toBe('File exceeds limit');
    expect(detailed.status).toBe(413);
    expect(detailed.reason).toBe('limit');
    expect(detailed.uploadMaxBytes).toBe(10_485_760);
  });
});

describe('serializeError', () => {
  it('serializes ClipperError with all fields', () => {
    const err = new ClipperError('storage_full', 'Quota reached', {
      status: 507,
      reason: 'user_quota',
      uploadMaxBytes: 5_000_000,
    });
    expect(serializeError(err)).toEqual({
      kind: 'storage_full',
      message: 'Quota reached',
      status: 507,
      reason: 'user_quota',
      uploadMaxBytes: 5_000_000,
    });
  });

  it('wraps generic Error and non-Error values as server errors', () => {
    expect(serializeError(new Error('boom'))).toEqual({
      kind: 'server',
      message: 'boom',
    });
    expect(serializeError('plain failure')).toEqual({
      kind: 'server',
      message: 'plain failure',
    });
    expect(serializeError(42)).toEqual({
      kind: 'server',
      message: '42',
    });
  });
});

describe('errorMessageKey', () => {
  it('maps error kinds to chrome.i18n message keys', () => {
    expect(errorMessageKey('not_connected')).toBe('error_not_connected');
    expect(errorMessageKey('clip_unconfirmed')).toBe('error_clip_unconfirmed');
    expect(errorMessageKey('permission_denied')).toBe('error_permission_denied');
  });
});
