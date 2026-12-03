import { apiJson } from '/common/api.js';

export const MUSCLE_GROUPS = [
    { code: 'CHEST', name: 'Грудь' },
    { code: 'BACK', name: 'Спина' },
    { code: 'SHOULDERS', name: 'Плечи' },
    { code: 'LEGS', name: 'Ноги' },
    { code: 'ARMS', name: 'Руки' },
    { code: 'CORE', name: 'Кор' }
];

export function loadWorkoutAnalytics(from, to) {
    const params = new URLSearchParams({ from: from.toISOString(), to: to.toISOString() });
    return apiJson(`/api/workouts/analytics?${params}`);
}

export function monthsBefore(date, months) {
    const month = new Date(date);
    month.setDate(1);
    month.setMonth(month.getMonth() - months);
    const lastDay = new Date(month.getFullYear(), month.getMonth() + 1, 0).getDate();
    month.setDate(Math.min(date.getDate(), lastDay));
    return month;
}

export function calendarDay(date) {
    return new Date(date.getFullYear(), date.getMonth(), date.getDate());
}

export function sessionsInRange(sessions, from, to) {
    return sessions.filter(({ completedAt }) => {
        const completed = new Date(completedAt);
        return completed >= from && completed < to;
    });
}

const numberFormatter = new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 1 });
const shortDateFormatter = new Intl.DateTimeFormat('ru-RU', { day: 'numeric', month: 'short' });
const fullDateFormatter = new Intl.DateTimeFormat('ru-RU', {
    day: 'numeric', month: 'long', year: 'numeric'
});

export function formatNumber(value) {
    return Number.isFinite(value) ? numberFormatter.format(value) : '—';
}

export function formatDate(value, short = false) {
    return (short ? shortDateFormatter : fullDateFormatter).format(new Date(value));
}

export function formatElapsed(value, now = new Date()) {
    const minutes = Math.max(0, Math.floor((now - new Date(value)) / 60_000));
    if (minutes < 1) return 'Менее минуты назад';
    const hours = Math.floor(minutes / 60);
    const days = Math.floor(hours / 24);
    if (days) return hours % 24 ? `${days} дн. ${hours % 24} ч назад` : `${days} дн. назад`;
    return hours ? `${hours} ч назад` : `${minutes} мин назад`;
}

export function summarizeRecovery(sessions) {
    const groups = MUSCLE_GROUPS.map(({ code, name }) => ({
        code, name, lastAt: null, sessions: 0, sets: 0
    }));
    let wellness = null;
    let fatigue = null;
    let wellnessTotal = 0;
    let fatigueTotal = 0;
    let wellnessCount = 0;
    let fatigueCount = 0;

    for (const session of sessions) {
        const { completedAt } = session;
        if (session.wellness !== null) {
            wellness = { value: session.wellness, completedAt };
            wellnessTotal += session.wellness;
            wellnessCount += 1;
        }
        if (session.fatigue !== null) {
            fatigue = { value: session.fatigue, completedAt };
            fatigueTotal += session.fatigue;
            fatigueCount += 1;
        }
        for (const group of groups) {
            const sets = session.muscleSets[group.code] ?? 0;
            if (sets <= 0) continue;

            group.lastAt = completedAt;
            group.sessions += 1;
            group.sets += sets;
        }
    }

    return {
        groups, wellness, fatigue,
        averageWellness: wellnessCount ? wellnessTotal / wellnessCount : null,
        averageFatigue: fatigueCount ? fatigueTotal / fatigueCount : null,
        wellnessCount, fatigueCount
    };
}
