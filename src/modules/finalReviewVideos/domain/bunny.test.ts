import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { readFileSync } from 'node:fs';
import { changeLibrary, toLibrary } from '../../../../api/_videoLibraryTypes.ts';

// The server file imports its neighbours by their built names, so its pure parts are taken from the text.
const text = readFileSync('api/_bunny.ts', 'utf8');
const take = (name: string) => {
  const from = text.indexOf(`export function ${name}(`);
  return text.slice(from, text.indexOf('\n}\n', from) + 2).replace(/^export /, '');
};
const js = `${take('signBunnyUrl')}\n${take('readyFile')}`
  .replace('(host: string, path: string, expires: number, key: string): string', '(host, path, expires, key)')
  .replace('(video: BunnyVideo): string | null', '(video)');
const { signBunnyUrl, readyFile } = new Function('crypto', 'FINISHED', `${js}; return { signBunnyUrl, readyFile };`)(crypto, 4);

describe('videos on Bunny', () => {
  it('signs the file and the end time as Bunny asks', () => {
    const expected = crypto.createHmac('sha256', 'k').update('/id/play_480p.mp41800000000').digest('base64')
      .replace(/\+/g, '-').replace(/\//g, '_').replace(/=/g, '');
    assert.equal(
      signBunnyUrl('x.b-cdn.net', '/id/play_480p.mp4', 1800000000, 'k'),
      `https://x.b-cdn.net/id/play_480p.mp4?token=HS256-${expected}&expires=1800000000`
    );
  });

  it('uses a copy only when it is finished and has a plain file', () => {
    const done = { guid: 'g', status: 4, hasMP4Fallback: true, availableResolutions: '240p,480p' };
    assert.equal(readyFile(done), 'play_480p.mp4');
    assert.equal(readyFile({ ...done, status: 3 }), null);
    assert.equal(readyFile({ ...done, hasMP4Fallback: false }), null);
    assert.equal(readyFile({ ...done, availableResolutions: null }), null);
  });

  it('saving the same file again keeps its copy, and a new file drops it', () => {
    const item = { id: 'a', serviceId: '8', serviceKey: 'final_review', title: 'أ', createdAt: '2026-12-01' };
    const from = toLibrary({ items: [item], folders: [], sources: { a: { driveFileId: 'd', bunnyId: 'b' } } });
    const save = (driveFileId: string) => changeLibrary(from, 'saveVideo', { item, source: { driveFileId } }, 'now').sources.a;
    assert.equal(save('d').bunnyId, 'b');
    assert.equal(save('new').bunnyId, undefined);
  });
});
