/** What the search field answers by itself: sums, units, money and the time somewhere else. */
import { formatNumber } from '../core/arithmetic.js';
import { prefs } from '../core/prefs.js';
import { dateText, timeText } from '../core/region.js';
import { exchange, knowsRates, ratesFrom, readMoney } from './currencies.js';
import { convert, niceNumber, workOut } from './sums.js';
import { allZones } from './zones.js';

/** Large cities that have no time zone of their own name. */
const cities = {
  'abu dhabi': 'Dubai', alexandria: 'Cairo', barcelona: 'Madrid', beijing: 'Shanghai',
  boston: 'New_York', delhi: 'Kolkata', doha: 'Qatar', geneva: 'Zurich', giza: 'Cairo',
  hamburg: 'Berlin', houston: 'Chicago', jeddah: 'Riyadh', mecca: 'Riyadh', medina: 'Riyadh',
  miami: 'New_York', milan: 'Rome', mumbai: 'Kolkata', munich: 'Berlin', osaka: 'Tokyo',
  'san francisco': 'Los_Angeles', seattle: 'Los_Angeles', washington: 'New_York',
}; // prettier-ignore

/** "time in tokyo" or "tokyo time" as { time, day, name }, or null. */
export function timeIn(text, now = new Date()) {
  const match = /^(?:time (?:in|at) (.+)|(.+) time)$/.exec(text.trim().toLowerCase());
  const city = (match?.[1] ?? match?.[2])?.trim();
  if (!city) return null;
  const wanted = (Object.hasOwn(cities, city) ? cities[city] : city)
    .replace(/ /g, '_')
    .toLowerCase();
  const zone = allZones().find((one) => one.toLowerCase().split('/').pop() === wanted);
  if (!zone) return null;
  return {
    time: timeText(now, { zone }),
    day: dateText(now, { weekday: 'long', day: 'numeric', month: 'long', timeZone: zone }),
    name: city.replace(/(^|\s)\p{L}/gu, (letter) => letter.toUpperCase()),
  };
}

/**
 * The answer to what was typed, or null: { kind, title, detail, copy }. Money needs rates from the
 * internet, and without them `kind` is "ask".
 */
export function answerTo(text) {
  const sum = workOut(text);
  if (sum !== null) {
    const plain = formatNumber(sum);
    const title = Number.isInteger(sum) && Math.abs(sum) < 1e15 ? niceNumber(sum) : plain;
    return { kind: 'sum', title, detail: `${text.replace(/\s*=\s*$/, '')} =`, copy: plain };
  }
  const unit = convert(text);
  if (unit)
    return {
      kind: 'unit',
      title: unit.text,
      detail: `${unit.from} =`,
      copy: unit.text.replace(/,/g, ''),
    };
  const money = readMoney(text);
  if (money) {
    const from = `${niceNumber(money.number)} ${money.from}`;
    if (!prefs.askRates || !knowsRates())
      return {
        kind: 'ask',
        title: `${from} in ${money.to}`,
        detail: prefs.askRates
          ? 'There are no exchange rates yet. Try again'
          : 'Download exchange rates once a day from open.er-api.com?',
      };
    const title = exchange(money);
    if (title)
      return {
        kind: 'money',
        title,
        detail: `${from} · Rates of ${ratesFrom()} by Exchange Rate API`,
        copy: title.replace(/,/g, ''),
      };
  }
  const there = timeIn(text);
  return there
    ? { kind: 'time', title: there.time, detail: `${there.name} · ${there.day}`, copy: there.time }
    : null;
}
