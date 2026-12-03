# FitMaster 2.0

FitMaster — веб-приложение для планирования тренировок, записи подходов и подбора следующей тренировки по фактическим результатам. [Репозиторий FitMaster](https://github.com/DevilTrixster/FitMaster-2.0)

## Установка на Windows

На каждой машине установи Git, Node.js 24 LTS с npm, Python 3.14 и PostgreSQL 18 с pgAdmin 4 и командными инструментами. При установке PostgreSQL задай пароль пользователя `postgres`. В примерах используется порт `5432`. Если выбрал другой, подставь его в команды и настройки подключения. Затем открой новое окно PowerShell. [Git](https://git-scm.com/downloads/) · [Node.js](https://nodejs.org/en/about/previous-releases) · [Python](https://www.python.org/downloads/) · [PostgreSQL для Windows](https://www.postgresql.org/download/windows/)

1. [Клонировать репозиторий](#1-клонировать-репозиторий)
2. [Установить зависимости](#2-установить-зависимости)
3. [Настроить окружение](#3-настроить-окружение)
4. [Создать базу и применить миграции](#4-создать-базу-и-применить-миграции)
5. [Запустить FitMaster](#5-запустить-fitmaster)
6. [Проверить работоспособность](#6-проверить-работоспособность)

### 1. Клонировать репозиторий

Открой PowerShell в папке, где хочешь разместить проект.

```powershell
git clone https://github.com/DevilTrixster/FitMaster-2.0.git
Set-Location .\FitMaster-2.0
```

Если GitHub запросит авторизацию, войди под аккаунтом с доступом к репозиторию. Все команды npm ниже выполняются из папки `FitMaster-2.0`, где находится `package.json`.

### 2. Установить зависимости

Выполни команды по порядку в PowerShell. `npm.cmd ci` устанавливает Node.js-зависимости из `package-lock.json`, а `pip` ставит библиотеки AI-сервиса в отдельное виртуальное окружение `ai-service\.venv`.

```powershell
git --version
node --version
npm.cmd --version
py -3 --version

npm.cmd ci
py -3 -m venv .\ai-service\.venv
& .\ai-service\.venv\Scripts\python.exe -m pip install -r .\ai-service\requirements.txt
```

Если Python доступен как `python`, а команда `py` отсутствует, для создания окружения используй `python -m venv .\ai-service\.venv`. `npm.cmd` запускается в PowerShell и при отключённом выполнении скриптов `.ps1`.

### 3. Настроить окружение

Создай корневой `.env` из [`.env.example`](.env.example). Если файл уже есть, команда его сохранит. Вторая команда выводит случайный секрет для `ACCESS_TOKEN_SECRET`.

```powershell
if (-not (Test-Path -LiteralPath '.env')) {
    Copy-Item -LiteralPath '.env.example' -Destination '.env'
}
node -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))"
```

В редакторе заполни `.env` по примеру ниже. Вместо `REPLACE_…` подставь свои значения. Заранее выбери пароль для роли `fitmaster`, чтобы использовать его при создании базы на следующем шаге. Для OpenRouter создай API-ключ в своём аккаунте. [Документация OpenRouter](https://openrouter.ai/docs/quickstart)

```dotenv
PORT=3000
DB_HOST=127.0.0.1
DB_PORT=5432
DB_USER=fitmaster
DB_PASSWORD=REPLACE_WITH_DATABASE_PASSWORD
DB_NAME=fitmaster_db
DATABASE_URL=postgresql://fitmaster:REPLACE_WITH_URL_ENCODED_PASSWORD@127.0.0.1:5432/fitmaster_db
ACCESS_TOKEN_SECRET=REPLACE_WITH_RANDOM_HEX_SECRET

AI_API_KEY=REPLACE_WITH_OPENROUTER_KEY
AI_BASE_URL=https://openrouter.ai/api/v1
AI_MODEL=openrouter/free
AI_SERVICE_URL=http://127.0.0.1:8000
AI_SERVICE_TIMEOUT_MS=120000
AI_GENERATION_TIMEOUT_SECONDS=90
```

- **PostgreSQL.** Express подключается через `DB_*`, а миграции через `DATABASE_URL`. Укажи одну и ту же базу, роль, пароль и порт. `DB_PASSWORD` принимает исходный пароль, а в `DATABASE_URL` специальные символы кодируются, например `@` как `%40`. Если в `DB_PASSWORD` есть `#` или пробелы, заключи значение в кавычки.
- **OpenRouter.** Достаточно `AI_API_KEY`. Имя `API_KEY` тоже поддерживается. Сервис сначала пробует бесплатные Gemma 4 с отключёнными рассуждениями. При сбоях доступны другая модель и маршрутизатор `openrouter/free`. Через `AI_MODEL` можно указать приоритетную модель с суффиксом `:free`. На одну модель отводится до 35 секунд, а общий лимит по умолчанию составляет 90 секунд. [Настройки рассуждений](https://openrouter.ai/docs/guides/best-practices/reasoning-tokens) · [Бесплатный маршрутизатор](https://openrouter.ai/openrouter/free)
- **Авторизация.** `ACCESS_TOKEN_SECRET` подписывает токены входа. Храни секрет, пароль базы и ключ OpenRouter в локальном `.env`, который исключён из Git.

### 4. Создать базу и применить миграции

Выбери удобный способ создания базы. В обоих случаях итог один — локальная база `fitmaster_db` с владельцем `fitmaster`. Пароль администратора `postgres` нужен для первоначального подключения, пароль роли `fitmaster` — для приложения и миграций.

#### Вариант A. Через pgAdmin 4

1. Открой pgAdmin 4 и подключись к своему серверу PostgreSQL с учётной записью `postgres`. Если сервера ещё нет в списке, выбери **Servers → Register → Server**. На вкладке **General** задай имя, например `Local PostgreSQL`, а на вкладке **Connection** укажи хост `127.0.0.1`, порт `5432`, **Maintenance database** `postgres` и имя пользователя `postgres`. Введи пароль, заданный при установке PostgreSQL.
2. Нажми правой кнопкой на **Login/Group Roles → Create → Login/Group Role**. На вкладке **General** введи имя `fitmaster`, на вкладке **Definition** задай пароль из `DB_PASSWORD`, на вкладке **Privileges** включи **Can login?**. Нажми **Save**.
3. Нажми правой кнопкой на **Databases → Create → Database**. В поле **Database** введи `fitmaster_db`, в поле **Owner** выбери `fitmaster`. Нажми **Save**. [Роли в pgAdmin](https://www.pgadmin.org/docs/pgadmin4/latest/role_dialog.html) · [Создание базы в pgAdmin](https://www.pgadmin.org/docs/pgadmin4/latest/database_dialog.html)

#### Вариант B. Через PowerShell и psql

Подключись к PostgreSQL. Если у тебя другая версия или папка установки, подставь фактический путь к `psql.exe`. Если менял порт, укажи его вместо `5432`.

```powershell
& 'C:\Program Files\PostgreSQL\18\bin\psql.exe' -h 127.0.0.1 -p 5432 -U postgres -d postgres -W
```

Когда появится приглашение `postgres=#`, последовательно выполни команды ниже. После `\password fitmaster` введи пароль из `DB_PASSWORD` дважды.

```sql
CREATE ROLE fitmaster LOGIN;
\password fitmaster
CREATE DATABASE fitmaster_db OWNER fitmaster;
\q
```

`\q` вернёт тебя в PowerShell. [Документация psql](https://www.postgresql.org/docs/18/app-psql.html)

#### Применить или откатить миграции

После создания базы выполни команду миграций из корня проекта.

```powershell
npm.cmd run migrate:up
```

Команда применит все ожидающие миграции. На пустой базе они создадут таблицы, установят расширения `pgcrypto` и `citext`, заполнят каталог упражнений и добавят системные шаблоны. PostgreSQL хранит список применённых миграций в `pgmigrations`. Сообщение `Migrations complete!` означает, что команда завершилась успешно.

Эта команда откатывает **последнюю применённую миграцию**.

```powershell
npm.cmd run migrate:down
```

Откат выполняет код `down` и может удалить данные. Для проверки отката используй тестовую базу, а перед откатом рабочей базы сделай резервную копию. Чтобы снова применить откатанную миграцию, выполни `npm.cmd run migrate:up`.

### 5. Запустить FitMaster

Из корня проекта можно запустить оба сервиса одной командой.

```powershell
npm.cmd run dev:all
```

Скрипт запускает Express и AI-сервис. При первом запуске он может пересоздать `ai-service\.venv` и повторно установить Python-зависимости. Оставь окно PowerShell открытым. Чтобы остановить оба процесса, нажми `Ctrl+C`.

Если нужно использовать окружение из шага 2 и видеть журналы раздельно, открой два окна PowerShell в корне проекта. В первом запусти основной сервер.

```powershell
npm.cmd run dev
```

Во втором запусти AI-сервис.

```powershell
Set-Location .\ai-service
& .\.venv\Scripts\python.exe -m uvicorn main:app --host 127.0.0.1 --port 8000
```

Для запуска **собранной версии** Express выполни из корня проекта `npm.cmd run build`, затем `npm.cmd start`. Скомпилированный сервер хранится в `dist/`, а страницы загружаются из `public/`.

### 6. Проверить работоспособность

| Проверка | Что должно получиться |
| --- | --- |
| [Сайт FitMaster](http://localhost:3000/) | Открывается главная страница. |
| [Express /health](http://localhost:3000/health) | Возвращает `status: ok`. |
| [Стартовые шаблоны](http://localhost:3000/api/workout-patterns/type/DEFAULT) | PostgreSQL отдаёт `Default Chest`, `Default Back` и `Default Legs`. В них 5, 6 и 6 упражнений соответственно. |
| [FastAPI /health](http://127.0.0.1:8000/health) | Возвращает `status: ok` и имя приоритетной модели в поле `model_router`. |
| [FastAPI /docs](http://127.0.0.1:8000/docs) | Открывается Swagger UI для AI-сервиса. |
| [FastAPI /health/ai](http://127.0.0.1:8000/health/ai) | Возвращает тестовый ответ и имя модели. Каждый вызов расходует один запрос OpenRouter. |

Проверь полный сценарий в браузере.

1. Зарегистрируйся и выбери три дня тренировок, чтобы увидеть все три стартовых плана в личном кабинете.
2. Начни одну из тренировок, заполни результаты подходов и оценки самочувствия и усталости, затем нажми **Завершить тренировку**.
3. Дождись фоновой адаптации. В расписании должна появиться следующая тренировка с учётом твоих результатов. Для стартовой схемы она включает 3–4 упражнения на основную группу мышц и 2–3 на вспомогательную.

Сборку TypeScript и тесты Python можно проверить из корня проекта. Тесты Python используют заглушки модели и работают без ключа OpenRouter и подключения к PostgreSQL.

```powershell
npm.cmd run build
Push-Location .\ai-service
& .\.venv\Scripts\python.exe -m unittest discover -s tests -v
Pop-Location
```

## Как работает FitMaster

Express раздаёт интерфейс из [`public/`](public/) и обслуживает API авторизации, профиля, упражнений и тренировок. Код основного сервера находится в [`src/`](src/), миграции — в [`src/infrastructure/database/migrations/`](src/infrastructure/database/migrations/). Python-сервис в [`ai-service/`](ai-service/) получает данные по HTTP от Express. Для проекта нужна одна база PostgreSQL.

| Стартовый шаблон | Основная группа | Вспомогательная группа |
| --- | --- | --- |
| `Default Chest` | Грудь, 3 упражнения | Трицепс, 2 упражнения |
| `Default Back` | Спина, 4 упражнения | Бицепс, 2 упражнения |
| `Default Legs` | Ноги, 4 упражнения | Кор, 2 упражнения |

После завершения тренировки Express сохраняет фактические показатели в `user_workout_result.actual_data` и запускает адаптацию в фоне. FastAPI учитывает историю, замены упражнений и оценки пользователя, просит OpenRouter составить план из активного каталога и проверяет ответ. Express сохраняет шаблон как `ADAPTIVE` с источником `ADAPTATION` и ставит новую тренировку на ближайший свободный день из выбранных пользователем.

## Перенос базы на второй компьютер

Если нужна текущая история на второй машине, перенеси данные **до** запуска миграций на ней. В примерах используются стандартные пути PostgreSQL 18, порт `5432` и роль `fitmaster`.

На первой машине останови приложение и создай дамп.

```powershell
& 'C:\Program Files\PostgreSQL\18\bin\pg_dump.exe' -h 127.0.0.1 -p 5432 -U fitmaster -Fc -f fitmaster.dump fitmaster_db
```

На второй машине создай пустую базу по шагу 4 и скопируй на неё дамп. Открой PowerShell в папке с дампом и восстанови базу.

```powershell
& 'C:\Program Files\PostgreSQL\18\bin\pg_restore.exe' -h 127.0.0.1 -p 5432 -U fitmaster --exit-on-error --no-owner --no-acl -d fitmaster_db fitmaster.dump
```

После восстановления вернись в папку проекта, примени оставшиеся миграции через `npm.cmd run migrate:up` и запусти FitMaster по шагу 5. Дамп содержит пользовательские данные. Храни его отдельно от репозитория. [pg_dump](https://www.postgresql.org/docs/18/app-pgdump.html) · [pg_restore](https://www.postgresql.org/docs/18/app-pgrestore.html)

Чтобы обновить уже работающую копию проекта, останови сервисы, сделай дамп базы и загрузи нужную версию исходников. Затем повтори установку зависимостей со шага 2, выполни `npm.cmd run migrate:up` и запусти сервисы.

## Если что-то не запускается

| Симптом | Что проверить |
| --- | --- |
| `ECONNREFUSED` или `password authentication failed` | Запущена ли служба PostgreSQL. Совпадают ли адрес, порт, имя базы и пароль в `DB_*` и `DATABASE_URL`. |
| Сервер требует `ACCESS_TOKEN_SECRET` | Переменную `ACCESS_TOKEN_SECRET` в корневом `.env` и текущую папку PowerShell. |
| В Python возникает `ModuleNotFoundError` | Установлены ли пакеты в `ai-service\.venv` и запускается ли именно его `python.exe` из папки `ai-service`. |
| FastAPI отвечает `degraded` | Поле `startup_error` в `/health` и наличие ключа OpenRouter. |
| `/health/ai` возвращает `401` или `429` | При `401` проверь ключ. При `429` проверь квоту или доступность бесплатных моделей. [Квоты OpenRouter](https://openrouter.ai/docs/api/reference/limits) |
| Тренировка сохранена, а следующая не появилась | Посмотри сообщение с отметкой `[Adaptation]` в терминале Express, затем проверь FastAPI и доступность свободного дня. |
