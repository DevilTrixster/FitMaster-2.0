import { Navbar } from '/components/navbar/Navbar.js';
import { apiJson, requireAuth } from '/common/api.js';
import {
    calendarDay,
    formatDate,
    formatElapsed,
    formatNumber,
    loadWorkoutAnalytics,
    monthsBefore,
    sessionsInRange,
    summarizeRecovery
} from '/common/workoutAnalytics.js';

if (!requireAuth()) {
    throw new Error('Authentication required.');
}

new Navbar(document.getElementById('navbar'), { authenticated: true }).render();

const goals = {
    weight_loss: 'Снижение веса',
    muscle_gain: 'Набор мышечной массы',
    strength: 'Развитие силы',
    maintenance: 'Поддержание формы',
    endurance: 'Развитие выносливости',
    aesthetics: 'Улучшение внешнего вида',
    recomposition: 'Рекомпозиция тела',
    mobility: 'Развитие подвижности',
    rehabilitation: 'Реабилитация',
    sports: 'Спортивная подготовка',
    event: 'Подготовка к событию',
    stress_relief: 'Снижение стресса',
    energy: 'Повышение энергии',
    competition: 'Подготовка к соревнованиям',
    posture: 'Улучшение осанки',
    healthy_aging: 'Активное долголетие'
};

const experience = {
    beginner: 'Начинающий', novice: 'Новичок', intermediate: 'Средний уровень',
    advanced: 'Продвинутый', master: 'Мастер'
};

const metricNames = { weight: 'Вес', reps: 'Повторения', duration: 'Длительность', distance: 'Дистанция' };
const metricUnits = { weight: 'кг', reps: 'повт.', duration: 'с', distance: 'м' };
const metricOrder = ['weight', 'reps', 'duration', 'distance'];
const svgNamespace = 'http://www.w3.org/2000/svg';
const exerciseSelect = document.getElementById('exerciseSelect');

const now = new Date();
const today = calendarDay(now);
const tomorrow = new Date(today);
tomorrow.setDate(tomorrow.getDate() + 1);
let sessions = [];
let globalMonths = 6;
let exerciseMonths = 1;
let recoveryDays = 0;

function element(id) {
    return document.getElementById(id);
}

function text(id, value) {
    element(id).textContent = value;
}

function htmlElement(tag, value = '', className = '') {
    const node = document.createElement(tag);
    node.textContent = value;
    if (className) node.className = className;
    return node;
}

function svgElement(tag, attributes) {
    const node = document.createElementNS(svgNamespace, tag);
    for (const [name, value] of Object.entries(attributes)) node.setAttribute(name, value);
    return node;
}

function setEmpty(emptyId, dataId, empty) {
    element(emptyId).hidden = !empty;
    element(dataId).hidden = empty;
}

function renderProfile(user) {
    if (user.avatarUrl) element('analyticsAvatar').src = user.avatarUrl;
    text('analyticsName', [user.firstName, user.lastName].filter(Boolean).join(' ') || user.nickname);
    const birth = new Date(`${user.birthDate}T00:00:00`);
    let age = now.getFullYear() - birth.getFullYear();
    if (now.getMonth() < birth.getMonth() || (
        now.getMonth() === birth.getMonth() && now.getDate() < birth.getDate()
    )) age -= 1;

    const goal = goals[user.fitnessGoal] ?? null;
    const ageText = Number.isFinite(age) && age >= 0
        ? `${age} ${age % 10 === 1 && age % 100 !== 11 ? 'год' :
            [2, 3, 4].includes(age % 10) && ![12, 13, 14].includes(age % 100) ? 'года' : 'лет'}`
        : null;
    text('analyticsGoal', [goal, ageText].filter(Boolean).join(' · ') || '—');
    text('analyticsHeight', user.height ? `${formatNumber(user.height)} см` : '—');
    text('analyticsWeight', user.weight ? `${formatNumber(user.weight)} кг` : '—');
    text('analyticsExperience', experience[user.experienceLevel] ?? '—');
}

function measure(type, value) {
    return Number.isFinite(value) ? `${formatNumber(value)} ${metricUnits[type]}` : '—';
}

function signed(value, unit) {
    if (!Number.isFinite(value)) return '—';
    const rounded = Math.round(value * 10) / 10 || 0;
    return `${rounded > 0 ? '+' : ''}${formatNumber(rounded)}${unit}`;
}

function relativeChange(value, previous) {
    return Number.isFinite(value) && previous > 0 ? (value - previous) / previous * 100 : null;
}

function setChange(id, value, suffix, comparison) {
    const node = element(id);
    node.hidden = !Number.isFinite(value);
    node.classList.toggle('positive', value > 0);
    node.classList.toggle('negative', value < 0);
    node.textContent = Number.isFinite(value) ? `${signed(value, suffix)} ${comparison}` : '';
}

function setDescription(values) {
    const displayed = new Map(
        values.map(({ type, value }) => [type, typeof value === 'string' ? value : formatNumber(value)])
    );
    const parts = metricOrder.filter((type) => displayed.has(type)).map((type) =>
        type === 'duration' ? displayed.get(type) : `${displayed.get(type)} ${metricUnits[type]}`
    );
    return parts.join(' × ');
}

function exerciseHistories(records) {
    const histories = new Map();
    for (const record of records) {
        const byExercise = new Map();
        for (const exercise of record.exercises) {
            if (!Object.keys(exercise.best).length) continue;

            const { exerciseId, name, best, target } = exercise;
            if (!byExercise.has(exerciseId)) byExercise.set(exerciseId, { name, best: {} });
            const observation = byExercise.get(exerciseId);
            for (const type of metricOrder) {
                if (best[type] && best[type].value > (observation.best[type]?.value ?? 0)) {
                    observation.best[type] = { ...best[type], target: target[type] };
                }
            }
        }
        for (const [id, observation] of byExercise) {
            if (!histories.has(id)) histories.set(id, { id, name: observation.name, observations: [] });
            const history = histories.get(id);
            history.name = observation.name;
            history.observations.push({ date: record.completedAt, ...observation });
        }
    }
    return [...histories.values()];
}

function exerciseSeries(history) {
    const observations = history?.observations ?? [];
    const type = metricOrder.find((item) => observations.some(({ best }) => best[item]));
    const points = observations.filter(({ best }) => best[type]).map(({ date, best }) => ({
        date, ...best[type]
    }));
    return { type, points };
}

function listLabels(container, labels) {
    container.replaceChildren(...labels.map((label) => htmlElement('span', label)));
}

function renderDates(id, points) {
    const first = new Date(points[0].date).getTime();
    const last = new Date(points.at(-1).date).getTime();
    const count = first === last ? 1 : Math.min(points.length, 5);
    const dates = Array.from({ length: count }, (_, index) =>
        formatDate(new Date(first + (last - first) * (count === 1 ? 0 : index / (count - 1))), true)
    );
    listLabels(element(id), [...new Set(dates)]);
}

function drawSeries(chart, points, max, width, height, pointLabel, adaptation = false) {
    const first = new Date(points[0].date).getTime();
    const last = new Date(points.at(-1).date).getTime();
    const x = (date) => first === last ? width / 2
        : 10 + (new Date(date).getTime() - first) / (last - first) * (width - 20);
    const y = (value) => height - 8 - value / max * (height - 16);
    const command = (point, value, start) => `${start ? 'M' : 'L'}${x(point.date)},${y(value)}`;
    const actualPath = points.map((point, index) => command(point, point.value, index === 0)).join(' ');
    const nodes = [svgElement('path', {
        class: adaptation ? 'adaptation-chart-line' : 'chart-line actual-line', d: actualPath
    })];

    let targetPath = '';
    let start = true;
    for (const point of points) {
        if (Number.isFinite(point.target)) {
            targetPath += command(point, point.target, start) + ' ';
            nodes.push(svgElement('circle', {
                class: 'chart-target-point', cx: x(point.date), cy: y(point.target), r: 4
            }));
        }
        start = !Number.isFinite(point.target);
    }
    if (targetPath) nodes.unshift(svgElement('path', { class: 'chart-line adaptation-line', d: targetPath }));

    for (const point of points) {
        const label = `${formatDate(point.date)} · ${pointLabel(point)}`;
        const dot = svgElement('circle', {
            class: adaptation ? 'adaptation-chart-point' : 'chart-point',
            cx: x(point.date), cy: y(point.value), r: 6, tabindex: 0, 'aria-label': label
        });
        const title = svgElement('title', {});
        title.textContent = label;
        dot.append(title);
        nodes.push(dot);
    }
    chart.replaceChildren(...nodes);
}

function populateExercises() {
    const choices = exerciseHistories(sessionsInRange(sessions, monthsBefore(today, 12), tomorrow))
        .sort((a, b) => a.name.localeCompare(b.name, 'ru'));
    exerciseSelect.disabled = !choices.length;
    if (!choices.length) return;
    exerciseSelect.replaceChildren(...choices.map(({ id, name }) => new Option(name, id)));

    const mostRecent = choices.reduce((latest, item) =>
        new Date(item.observations.at(-1).date) > new Date(latest.observations.at(-1).date) ? item : latest
    );
    exerciseSelect.value = String(mostRecent.id);
}

function renderProgress() {
    const records = sessionsInRange(sessions, monthsBefore(today, exerciseMonths), tomorrow);
    const history = exerciseHistories(records).find(({ id }) => String(id) === exerciseSelect.value);
    const { type, points } = exerciseSeries(history);
    setEmpty('progressEmpty', 'progressData', !points.length);
    if (!points.length) {
        text('progressExplanation', 'Лучший подход и цель тренировки на одной шкале.');
        return;
    }

    const latest = points.at(-1);
    const compare = points.length > 1 ? relativeChange(latest.value, points[0].value) : null;
    text('progressExplanation', `${metricNames[type]} · лучший подход и цель тренировки`);
    text('progressActual', measure(type, latest.value));
    text('progressTarget', measure(type, latest.target));
    text('progressTargetCaption', Number.isFinite(latest.target) ? '' : 'Цель в этой единице не задана');
    text('progressSet', setDescription(latest.values));
    text('progressDate', formatDate(latest.date));
    setChange('progressChange', compare, '%', 'за период');

    const maxValue = Math.max(...points.map(({ value, target }) => Math.max(value, target ?? 0)));
    const step = Math.max(1, Math.ceil(maxValue / 5));
    const max = step * 5;
    listLabels(element('progressTicks'), Array.from({ length: 6 }, (_, index) => formatNumber(max - index * step)));
    drawSeries(element('progressChart'), points, max, 900, 300, (point) =>
        Number.isFinite(point.target)
            ? `Факт ${measure(type, point.value)} · цель ${measure(type, point.target)}`
            : `Факт ${measure(type, point.value)}`
    );
    renderDates('progressDates', points);
}

function renderStatus(selected, histories, recovery) {
    const comparable = histories.map(exerciseSeries).filter(({ points }) => points.length > 1);
    const improved = comparable.filter(({ points }) => points.at(-1).value > points[0].value).length;
    text('statusProgress', comparable.length ? `${improved} из ${comparable.length}` : '—');
    text('statusProgressCaption', comparable.length
        ? 'Упражнения с ростом результата'
        : 'Нужны повторные выполнения упражнения');
    const sets = selected.reduce((total, { completedSets }) => total + completedSets, 0);
    text('statusLoad', selected.length ? formatNumber(sets) : '—');
    text('statusLoadCaption', selected.length ? `Подходы · тренировок ${selected.length}` : 'Выполненные подходы');
    for (const [id, rating] of [['statusWellness', recovery.wellness], ['statusFatigue', recovery.fatigue]]) {
        text(id, rating ? `${rating.value} из 5` : '—');
        text(`${id}Caption`, rating ? `Самооценка · ${formatDate(rating.completedAt, true)}` : 'Нет самооценок за период');
    }
}

function renderLoad(selected, previous, from) {
    const weighted = selected.some(({ volumeKg }) => volumeKg !== null);
    const measureSession = weighted ? ({ volumeKg }) => volumeKg : ({ completedSets }) => completedSets;
    const samples = selected.filter((session) => measureSession(session) > 0);
    setEmpty('loadEmpty', 'loadData', !samples.length);
    if (!samples.length) return;

    const sum = (list) => list.reduce((total, session) => total + measureSession(session), 0);
    const average = sum(samples) / samples.length;
    const previousSamples = previous.filter((session) => measureSession(session) > 0);
    const previousAverage = previousSamples.length ? sum(previousSamples) / previousSamples.length : null;
    text('loadMetric', weighted ? 'Средний тоннаж за тренировку' : 'Среднее число подходов за тренировку');
    text('loadAverage', weighted ? `${formatNumber(average)} кг` : formatNumber(average));
    text('loadLegend', weighted
        ? 'Тоннаж по подходам с указанным весом и повторениями'
        : 'Подходы с зафиксированным результатом');
    setChange('loadChange', relativeChange(average, previousAverage), '%', 'к прошлому периоду');

    const daysPerBar = globalMonths <= 3 ? 7 : globalMonths === 6 ? 14 : 31;
    const buckets = [];
    let start = new Date(from);
    while (start < tomorrow) {
        const end = new Date(start);
        end.setDate(end.getDate() + daysPerBar);
        buckets.push({ start, end, value: sum(sessionsInRange(samples, start, end)) });
        start = end;
    }

    const step = Math.max(1, Math.ceil(Math.max(...buckets.map(({ value }) => value)) / 4));
    const max = step * 4;
    listLabels(element('loadTicks'), Array.from({ length: 5 }, (_, index) => formatNumber(max - index * step)));
    const bars = element('loadBars');
    bars.style.gridTemplateColumns = `repeat(${buckets.length}, minmax(0, 1fr))`;
    const grid = Array.from({ length: 5 }, () => htmlElement('div', '', 'load-grid-line'));
    bars.replaceChildren(...grid, ...buckets.map(({ start, end, value }, index) => {
        const wrap = htmlElement('div', '', 'load-bar-wrap');
        const bar = htmlElement('div', '', 'load-bar');
        bar.style.height = `${value / max * 100}%`;
        const last = new Date(Math.min(end.getTime(), tomorrow.getTime()) - 1);
        wrap.title = `${formatDate(start, true)} – ${formatDate(last, true)} · ${formatNumber(value)} ${weighted ? 'кг' : 'подх.'}`;
        wrap.tabIndex = 0;
        wrap.setAttribute('aria-label', wrap.title);
        wrap.append(bar);
        if (index % (buckets.length > 7 ? 2 : 1) === 0) wrap.append(htmlElement('span', formatDate(start, true)));
        return wrap;
    }));
}

function renderMuscleBalance(groups) {
    const sum = groups.reduce((total, { sets }) => total + sets, 0);
    setEmpty('balanceEmpty', 'balanceData', !sum);
    if (!sum) return;

    const order = ['SHOULDERS', 'CHEST', 'ARMS', 'CORE', 'LEGS', 'BACK'];
    const values = order.map((code) => groups.find((group) => group.code === code));
    const percentages = values.map(({ sets }) => sets / sum * 100);
    const max = Math.max(25, Math.ceil(Math.max(...percentages) / 25) * 25);
    const point = (index, ratio) => {
        const angle = index * Math.PI / 3 - Math.PI / 2;
        return [180 + Math.cos(angle) * 96 * ratio, 135 + Math.sin(angle) * 96 * ratio];
    };
    const vertices = (ratios) => ratios.map((ratio, index) => point(index, ratio).join(',')).join(' ');
    const nodes = [0.25, 0.5, 0.75, 1].map((ratio) =>
        svgElement('polygon', { class: 'radar-grid', points: vertices(order.map(() => ratio)) })
    );
    values.forEach(({ name }, index) => {
        const [x2, y2] = point(index, 1);
        nodes.push(svgElement('line', { class: 'radar-axis', x1: 180, y1: 135, x2, y2 }));
        const [x, y] = point(index, 1.26);
        const label = svgElement('text', { x, y, class: 'radar-group-label', 'text-anchor': 'middle' });
        label.textContent = name;
        nodes.push(label);
    });
    const ratios = percentages.map((value) => value / max);
    nodes.push(svgElement('polygon', { class: 'radar-value', points: vertices(ratios) }));
    ratios.forEach((ratio, index) => {
        const [cx, cy] = point(index, ratio);
        nodes.push(svgElement('circle', { class: 'radar-point', cx, cy, r: 4 }));
    });
    element('balanceChart').replaceChildren(...nodes);
    element('balanceGroups').replaceChildren(...groups.map(({ name, sets }) => {
        const row = htmlElement('div');
        row.append(htmlElement('span', name), htmlElement('strong', `${formatNumber(sets / sum * 100)}%`));
        return row;
    }));
}

function renderRecovery() {
    const from = new Date(today);
    if (recoveryDays) from.setDate(from.getDate() - recoveryDays + 1);
    const selected = recoveryDays ? sessionsInRange(sessions, from, tomorrow) : sessions;
    const data = summarizeRecovery(selected);
    text('recoveryRatingTitle', recoveryDays ? 'Средние самооценки за период' : 'Последние самооценки');
    for (const [key, rating, average, count] of [
        ['Wellness', data.wellness, data.averageWellness, data.wellnessCount],
        ['Fatigue', data.fatigue, data.averageFatigue, data.fatigueCount]
    ]) {
        const value = recoveryDays ? average : rating?.value;
        text(`recovery${key}`, Number.isFinite(value) ? `${formatNumber(value)} из 5` : '—');
        text(`recovery${key}Note`, !rating ? 'Нет оценок' : recoveryDays
            ? `Записей с оценкой: ${count}` : formatDate(rating.completedAt));
        const bar = element(`recovery${key}Bar`);
        bar.hidden = !Number.isFinite(value);
        bar.value = value ?? 0;
    }

    element('recoveryGroups').replaceChildren(...data.groups.map((group) => {
        const row = htmlElement('div', '', 'recovery-detail-row');
        const label = htmlElement('div');
        label.append(
            htmlElement('span', group.name, 'group-name'),
            htmlElement('span', group.lastAt
                ? `Последняя нагрузка · ${formatDate(group.lastAt)}` : 'Нагрузка за период не записана', 'group-note')
        );
        const value = recoveryDays ? `Тренировок: ${group.sessions}`
            : group.lastAt ? formatElapsed(group.lastAt) : '—';
        row.append(label, htmlElement('strong', value));
        return row;
    }));
}

function renderGroupLoad(current, previous) {
    const max = Math.max(...current.map(({ sets }) => sets), ...previous.map(({ sets }) => sets));
    setEmpty('groupLoadEmpty', 'groupLoadList', !max);
    if (!max) return;

    element('groupLoadList').replaceChildren(...current.map(({ code, name, sets }) => {
        const prior = previous.find((item) => item.code === code).sets;
        const row = htmlElement('div', '', 'risk-row');
        const heading = htmlElement('div', '', 'risk-row-main');
        heading.append(
            htmlElement('span', name),
            htmlElement('small', `${formatNumber(sets)} подх. · было ${formatNumber(prior)}`)
        );
        const meter = htmlElement('div', '', 'risk-meter');
        meter.setAttribute('aria-hidden', 'true');
        const fill = htmlElement('span', '', 'high');
        fill.style.width = `${sets / max * 100}%`;
        meter.append(fill);
        row.append(heading, meter);
        return row;
    }));
}

function renderAdaptation(selected, previous) {
    const points = selected.filter(({ targetSets }) => targetSets > 0).map((session) => ({
        date: session.completedAt,
        value: session.metTargetSets / session.targetSets * 100,
        met: session.metTargetSets,
        total: session.targetSets
    }));
    setEmpty('adaptationEmpty', 'adaptationData', !points.length);
    if (!points.length) return;

    const complete = selected.reduce((total, { metTargetSets }) => total + metTargetSets, 0);
    const target = selected.reduce((total, { targetSets }) => total + targetSets, 0);
    const previousTarget = previous.reduce((total, { targetSets }) => total + targetSets, 0);
    const previousComplete = previous.reduce((total, { metTargetSets }) => total + metTargetSets, 0);
    const score = complete / target * 100;

    text('adaptationScore', `${formatNumber(score)}%`);
    text('adaptationSessions', formatNumber(points.length));
    text('adaptationSets', `${complete} из ${target}`);
    setChange('adaptationChange', previousTarget ? score - previousComplete / previousTarget * 100 : null, ' п. п.', 'к прошлому периоду');
    drawSeries(element('adaptationChart'), points, 100, 620, 150,
        (point) => `${point.met} из ${point.total} по плану · ${formatNumber(point.value)}%`, true);
    renderDates('adaptationDates', points);
}

function renderRecords(histories) {
    const records = histories.map(({ name, observations }) => {
        const { type, points } = exerciseSeries({ observations });
        const best = points.reduce((top, point) => point.value > top.value ? point : top);
        return { name, best, type };
    }).sort((a, b) => new Date(b.best.date) - new Date(a.best.date)).slice(0, 3);

    setEmpty('recordsEmpty', 'recordsList', !records.length);
    element('recordsList').replaceChildren(...records.map(({ name, best, type }) => {
        const card = htmlElement('article', '', 'record-card');
        const content = htmlElement('div', '', 'record-content');
        content.append(
            htmlElement('span', name, 'record-exercise'),
            htmlElement('strong', setDescription(best.values) || measure(type, best.value)),
            htmlElement('span', formatDate(best.date), 'record-date')
        );
        card.append(content);
        return card;
    }));
}

function renderPeriod() {
    const from = monthsBefore(today, globalMonths);
    const previousFrom = monthsBefore(today, globalMonths * 2);
    const current = sessionsInRange(sessions, from, tomorrow);
    const previous = sessionsInRange(sessions, previousFrom, from);
    const recovery = summarizeRecovery(current);
    const previousRecovery = summarizeRecovery(previous);
    const histories = exerciseHistories(current);
    renderStatus(current, histories, recovery);
    renderLoad(current, previous, from);
    renderMuscleBalance(recovery.groups);
    renderGroupLoad(recovery.groups, previousRecovery.groups);
    renderAdaptation(current, previous);
    renderRecords(histories);
}

function enablePeriodButtons(selector, onChange) {
    const buttons = [...document.querySelectorAll(selector)];
    for (const button of buttons) {
        button.addEventListener('click', () => {
            for (const item of buttons) {
                item.classList.toggle('active', item === button);
                item.setAttribute('aria-pressed', String(item === button));
            }
            onChange(button.dataset);
        });
    }
}

enablePeriodButtons('.period-button', ({ months }) => {
    globalMonths = Number(months);
    renderPeriod();
});
enablePeriodButtons('.chart-period', ({ months }) => {
    exerciseMonths = Number(months);
    renderProgress();
});
enablePeriodButtons('.recovery-period', ({ days }) => {
    recoveryDays = Number(days);
    renderRecovery();
});
exerciseSelect.addEventListener('change', renderProgress);

async function initialize() {
    const [profile, analytics] = await Promise.allSettled([
        apiJson('/api/profile/me'),
        loadWorkoutAnalytics(monthsBefore(today, 24), tomorrow)
    ]);
    if (profile.status === 'fulfilled') renderProfile(profile.value);
    if (analytics.status === 'fulfilled') {
        sessions = analytics.value;
        populateExercises();
    }

    renderPeriod();
    renderProgress();
    renderRecovery();

    if (analytics.status === 'rejected') {
        text('analyticsStatus', 'Не удалось загрузить результаты тренировок. Обнови страницу, чтобы повторить.');
    } else if (profile.status === 'rejected') {
        text('analyticsStatus', 'Не удалось загрузить данные профиля.');
    } else {
        element('analyticsStatus').hidden = true;
    }
}

void initialize();
