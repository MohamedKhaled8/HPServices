import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { formatLength, formatTime, isWatched, lastUnfinished, pickQuality, resumeTime } from './watching.ts';

const part = (time: number, duration = 1000, at = 1) => ({ time, duration, at });
const qualities = [{ height: 480, url: 'b' }, { height: 360, url: 'a' }];

describe('watching a video', () => {
  it('continues only a video that was really started and not finished', () => {
    assert.equal(resumeTime(undefined), 0);
    assert.equal(resumeTime(part(5)), 0);
    assert.equal(resumeTime(part(300)), 300);
    assert.equal(resumeTime(part(970)), 0);
    assert.equal(isWatched(part(970)), true);
  });

  it('a phone gets the light file by itself, and a choice always wins', () => {
    assert.equal(pickQuality(qualities, 'auto', 390)?.height, 360);
    assert.equal(pickQuality(qualities, 'auto', 768)?.height, 480);
    assert.equal(pickQuality(qualities, 480, 390)?.height, 480);
    assert.equal(pickQuality(qualities, 360, 1080)?.height, 360);
    assert.equal(pickQuality(qualities, 240, 1080)?.height, 360);
    assert.equal(pickQuality([], 'auto', 390), null);
  });

  it('offers the unfinished video watched last', () => {
    const history = { a: part(100, 1000, 1), b: part(200, 1000, 5), c: part(990, 1000, 9), gone: part(300, 1000, 10) };
    assert.equal(lastUnfinished(history, ['a', 'b', 'c']), 'b');
    assert.equal(lastUnfinished({}, ['a']), null);
  });

  it('writes times and lengths', () => {
    assert.equal(formatTime(0), '0:00');
    assert.equal(formatTime(245), '4:05');
    assert.equal(formatTime(3723), '1:02:03');
    assert.equal(formatTime(NaN), '0:00');
    assert.equal(formatLength(139), 'دقيقتين');
    assert.equal(formatLength(4800), 'ساعة و 20 دقيقة');
    assert.equal(formatLength(7200), 'ساعتين');
  });
});
