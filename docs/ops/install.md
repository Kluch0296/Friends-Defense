# Установка Friends Defense

Документ описывает установку собранного комплекта на Linux-сервер. Примеры путей и юнита соответствуют проверенной схеме: postmarketOS/Alpine на aarch64 (musl), systemd 261, порт 8083 (порт 8082 на целевом сервере занят). Для публикации в интернет см. `network.md`.

## 1. Требования

- Node.js из пакета `nodejs` ветки 24: версии 24.18.1 или новее и ниже 25 (поле `engines` в `package.json`: `>=24.18.1 <25`). Пакет `nodejs-current` не подходит.
  ```
  sudo apk add nodejs
  /usr/bin/node --version
  ```
- Путь `/usr/bin/node` используется во всех юнитах и командах, в том числе с `sudo -u`. Другой путь к Node не задавайте.
- Linux на ARM64 или x64, systemd. Проверено на aarch64 musl (postmarketOS/Alpine), systemd 261. Другие дистрибутивы подходят при тех же требованиях к Node и systemd.
- Отдельный системный пользователь `friends-defense` без входа в оболочку.
- Права `sudo` для создания каталогов и установки юнита. Команды с `sudo` выполняет пользователь сервера, не исполнитель.

## 2. Состав комплекта

Комплект собирается командой релиза и содержит:

- `package.json`, `package-lock.json` и `README.md`;
- `dist/` с `dist/main.js` (служба), `dist/ops.js` (операторские команды) и `dist/tools/` (проверка хоста, нагрузка и учения, см. `load-and-drills.md`);
- `docs/ops/` и `deploy/` (документация и примеры: юнит, таймер проверки копий, пример правил nftables, пример прокси nginx);
- `release-manifest.json` и `SHA256SUMS` для проверки целостности.

Комплект поставляется архивом `tar.gz`. Сборку, сверку зависимостей и подготовку архива выполняет машина разработки; сервер получает только готовый архив и ничего не собирает. Это снижает риск того, что на сервере окажется непроверенный код или случайно загруженные зависимости. Перед распаковкой сверьте контрольную сумму архива с `sha256sum`, затем после распаковки проверьте комплект командой `node dist/ops.js verify-release` из его каталога. Если проверка не проходит, файлы изменены или повреждены при передаче. В таком случае не запускайте комплект, а загрузите его заново из проверенного источника.

В комплект не входят `.env`, `.discord-access.json`, базы данных, каталоги `data/` и файлы блокировок. Производственные зависимости ставятся на машине сборки из `package-lock.json` командой `npm ci --omit=dev --ignore-scripts --offline`. На сервере не используйте `npm install`, `npm update` и `npm ci`: на сервере npm не нужен.

При сборке комплекта файлы описаний типов (`*.d.ts`, `*.d.mts`, `*.d.cts`) в `node_modules` удаляются: служба их не загружает. Число удалённых файлов записано в `release-manifest.json` в поле `dependencies.prunedTypeDeclarations`.

## 3. Раскладка каталогов

```
/opt/friends-defense/releases/<версия>/   распакованный комплект
/opt/friends-defense/current              символическая ссылка на активную версию
/var/lib/friends-defense/                 данные: world.sqlite, backups/, replaced-*
/etc/friends-defense/                     файл среды и список Discord-доступа
```

Создайте пользователя и каталоги. На Alpine (postmarketOS) пользователь создаётся командами `addgroup`/`adduser`:

```
sudo addgroup -S friends-defense
sudo adduser -S -D -H -h /var/lib/friends-defense -s /sbin/nologin -G friends-defense friends-defense
sudo install -d -m 0700 -o friends-defense -g friends-defense /var/lib/friends-defense
sudo install -d -m 0750 -o root -g friends-defense /etc/friends-defense
sudo install -d /opt/friends-defense/releases
```

На других дистрибутивах пользователь создаётся командой `sudo useradd --system --home-dir /var/lib/friends-defense --shell /usr/sbin/nologin friends-defense` (группа `friends-defense` создаётся вместе с ним).

Каталог данных доступен только службе (0700). Каталог `/etc/friends-defense` принадлежит root и читается группой службы (0750): служба читает файлы среды через группу, но не может их изменить.

Каталог `/var/lib/friends-defense` хранит мир и резервные копии. Его содержимое меняют только команды `dist/ops.js` и сама служба, поэтому не кладите туда файлы вручную. Каталог `releases` держит несколько версий рядом: переход на другую версию и откат занимают одну команду переключения ссылки `current` (см. `update-rollback.md`).

Распакуйте комплект в `/opt/friends-defense/releases/<версия>` и укажите на него ссылку `current`. Сначала сверьте контрольную сумму архива, до распаковки. Распаковка от root, владелец каталогов версии остаётся root (служба не должна менять свой код). Архив собран на машине разработки, поэтому права файлов после распаковки могут быть шире нужных: их сужают второй и третьей командами.

```
sha256sum <файл комплекта>.tar.gz
sudo tar -xzf <файл комплекта>.tar.gz -C /opt/friends-defense/releases
sudo chown -R root:root /opt/friends-defense/releases/<версия>
sudo chmod -R go-w /opt/friends-defense/releases/<версия>
find /opt/friends-defense/releases/<версия> -perm /022
cd /opt/friends-defense/releases/<версия> && /usr/bin/node dist/ops.js verify-release
sudo ln -sfn /opt/friends-defense/releases/<версия> /opt/friends-defense/current
```

Последняя команда `find` ничего не должна вывести: пустой вывод означает, что группа и остальные не могут писать в комплект.

## 4. Файл среды

Файл среды `/etc/friends-defense/friends-defense.env` задаёт все переменные службы: `DISCORD_TOKEN`, `ADMIN_TOKEN`, `HOST`, `PORT`, `DATA_DIR`, `PUBLIC_ORIGIN` и `COOKIE_SECURE`.

Владелец файла и группа: `root:friends-defense`, режим 0640. Причина: systemd читает `EnvironmentFile` от root до сброса привилегий, а `ops check` запускается под `sudo -u friends-defense` и читает файл через группу. Служба не может изменить свои секреты, потому что её пользователь не владеет файлом.

Файл создаётся только тогда, когда его ещё нет. Существующий файл не перезаписывается никогда:

```
sudo test -e /etc/friends-defense/friends-defense.env || sudo install -m 0640 -o root -g friends-defense /opt/friends-defense/current/deploy/systemd/friends-defense.env.example /etc/friends-defense/friends-defense.env
```

Значения пишутся одной строкой без кавычек: так systemd и `node:util parseEnv` читают их одинаково. Пробелы вокруг знака равенства не ставьте, а комментарии начинайте с новой строки, которая начинается с символа `#`. Пробелы в начале и в конце значения и кавычки лучше не использовать: проверка `check`, описанная ниже, покажет, если переменная не принята.

`ADMIN_TOKEN` создайте на сервере, не выводя его в терминал. Команда записывает 64 шестнадцатеричных символа прямо в файл:

```
sudo sh -c 'umask 077; t=$(od -An -tx1 -N32 /dev/urandom | tr -d " \n"); printf "%s\n" "s/^ADMIN_TOKEN=\$/ADMIN_TOKEN=$t/" | sed -i -f - /etc/friends-defense/friends-defense.env'
```

После этой команды проверьте владельца и режим файла: `ls -l /etc/friends-defense/friends-defense.env` должен показать `root friends-defense` и `-rw-r-----`. Если режим или владелец другие, исправьте их командой `sudo chown root:friends-defense` и `sudo chmod 0640`. Не выводите содержимое файла в терминал, чат или журнал.

Остальные значения в файле:

- `DISCORD_TOKEN` — оставьте пустым, если Discord не нужен. Пустое значение явно выключает адаптер Discord, а игра продолжает работать.
- `DISCORD_CLIENT_ID` и `DISCORD_CLIENT_SECRET` — вход игроков через Discord в браузере (OAuth2 в Discord Developer Portal, приложение бота). Оба пустые: вход выключен, сайт только для наблюдения. Задавайте оба вместе: если заполнен только один, служба не запустится (`INVALID_DISCORD_OAUTH`). Секрет не выводите в журнал и чат. В Developer Portal добавьте адрес возврата `<PUBLIC_ORIGIN>/auth/discord/callback`, например `https://game.example.com/auth/discord/callback`.
- `HOST=0.0.0.0`, `PORT=8083` — служба слушает внутренний интерфейс; доступ ограничивает nftables (см. `network.md`).
- `PUBLIC_ORIGIN` и `COOKIE_SECURE` — для локальной сети `http://<внутренний-адрес>:8083` и `false`. Вход через Discord при http не на localhost выключен, даже с заполненными `DISCORD_CLIENT_*`. За HTTPS задайте `COOKIE_SECURE=true`. Значение `PUBLIC_ORIGIN` вписывайте через `sudoedit /etc/friends-defense/friends-defense.env` (он сохраняет владельца и режим), затем перезапустите службу и проверьте `/api/health`. Для публикации по HTTPS см. `network.md`.

Список Discord-доступа `/etc/friends-defense/discord-access.json` создаётся так же, с теми же правами (`root:friends-defense`, 0640), если его ещё нет. Содержимое для пустого списка:

```
sudo sh -c 'umask 027; test -e /etc/friends-defense/discord-access.json || printf "%s\n" "{\"allowedUserIds\":[]}" > /etc/friends-defense/discord-access.json'
sudo chown root:friends-defense /etc/friends-defense/discord-access.json
sudo chmod 0640 /etc/friends-defense/discord-access.json
```

Проверьте источник настроек, не запуская службу:

```
sudo -u friends-defense /usr/bin/node /opt/friends-defense/current/dist/ops.js check --config-env=/etc/friends-defense/friends-defense.env
```

Команда выводит одну строку JSON: источник, хост, порт, публичный адрес, признак `discord` (`enabled` или `disabled`), признак `adminToken` (значение `present`, сам токен не выводится) и состояние мира (`absent`, `older` или `current`). При ошибке выводится только код.

При запуске службы в журнале появляется строка `Вход через Discord: …`: `включён, адрес возврата …` либо `выключен` с причиной (не задан `DISCORD_CLIENT_ID`, список доступа не загружен или PUBLIC_ORIGIN не https). Секрет в эту строку не попадает.

### Перенос токена Discord (выполняет пользователь, гейт 8.5)

В 8.2 токен Discord не переносится. Вписывает его только пользователь; исполнитель и инструменты этого не делают.

1. Откройте файл только через `sudoedit`, он сохраняет владельца и режим: `sudoedit /etc/friends-defense/friends-defense.env`. Вставьте значение в строку `DISCORD_TOKEN=` вручную.
2. Не вставляйте токен в чат, в аргументы команд или в историю оболочки, и не копируйте файл среды в другое место.
3. Проверьте владельца и режим: `ls -l /etc/friends-defense/friends-defense.env` должен показать `root friends-defense` и `-rw-r-----`.
4. Проверьте источник настроек: `sudo -u friends-defense /usr/bin/node /opt/friends-defense/current/dist/ops.js check --config-env=/etc/friends-defense/friends-defense.env`. Признак `discord` должен быть `enabled`.
5. Перезапустите службу: `sudo systemctl restart friends-defense`.

Откат: снова откройте файл через `sudoedit`, очистите значение `DISCORD_TOKEN=`, затем выполните шаги 3 и 5. Признак `discord` вернётся к `disabled`.

## 5. Установка юнита и таймера

```
sudo cp /opt/friends-defense/current/deploy/systemd/friends-defense.service /etc/systemd/system/friends-defense.service
sudo cp /opt/friends-defense/current/deploy/systemd/friends-defense-backup-check.service /etc/systemd/system/friends-defense-backup-check.service
sudo cp /opt/friends-defense/current/deploy/systemd/friends-defense-backup-check.timer /etc/systemd/system/friends-defense-backup-check.timer
sudo systemctl daemon-reload
sudo systemctl enable --now friends-defense-backup-check.timer
```

Юнит `friends-defense.service` запускает `dist/main.js` в режиме `--service-env`, берёт переменные из `EnvironmentFile=` и работает от пользователя `friends-defense`. Лимиты памяти, задач и дескрипторов в нём (`MemoryHigh=448M`, `MemoryMax=576M`, `TasksMax=32`, `LimitNOFILE=1024`) откалиброваны по квитанции нагрузки целевого хоста. Входные числа и предел хоста описаны в `load-and-drills.md` §6. Не заменяйте `--service-env` на `--config-env` в юните: служба должна читать переменные из своего файла среды.

Таймер `friends-defense-backup-check.timer` ежедневно запускает `ops backup-status` (см. `backup-restore.md`). Сбой проверки виден как failed unit.

Автозапуск службы включайте после первого успешного запуска (см. `operation.md`):

```
sudo systemctl enable friends-defense
sudo systemctl start friends-defense
```

Если служба не запускается, сначала посмотрите причину в журнале (`journalctl -u friends-defense`). Код ошибки из таблицы в `operation.md` подскажет, что исправить: значение в файле среды, права каталогов или занятость каталога данных. Юнит перезапускается при сбое, но не более пяти раз за пять минут (`StartLimitBurst=5`): после этого systemd прекращает попытки, и причину нужно устранить вручную.

## 6. Локальный путь разработчика

Этот путь предназначен для проверки на собственной машине. Требования те же: Node.js 24.18.1 или новее из ветки 24.

```
npm ci
npm run build
```

Файл `.env` создаётся из примера, только если его ещё нет (PowerShell):

```
if (-not (Test-Path .env)) { Copy-Item deploy/examples/local.env.example .env }
```

Откройте `.env` в редакторе и задайте `ADMIN_TOKEN` (не короче 32 символов). Затем запустите:

```
npm start
```

`npm start` выбирает файл `.env` через `--config-env=.env`. Служба слушает `http://127.0.0.1:8082`. Не копируйте `.env` в другие места и не отправляйте его.

## 7. Первая проверка

```
/usr/bin/node /opt/friends-defense/current/dist/ops.js version
```

Команда выводит версию приложения, версию схемы (сейчас 4), контрольные суммы сборки и конфигурации и версию Node.js. Она не читает файл среды и не открывает базу. Дальнейшие действия описаны в `operation.md`.

Порядок установки в одном месте: сначала проверьте Node.js и целостность архива, затем создайте пользователя и каталоги, распакуйте комплект и переключите ссылку `current`, создайте файл среды и заполните его на сервере, установите юнит и таймер, и только после этого запускайте службу. Каждый шаг можно повторить: существующие файлы команды не перезаписывают, а уже созданный пользователь или каталог не мешает. Если шаг не прошёл, остановитесь и посмотрите причину в журнале, не переходя к следующему шагу. Проверки на собственной машине (раздел 6) не заменяют установку на сервере.

## 8. Офлайн-кеш npm на машине сборки

Сервер не собирает комплект и не ставит зависимости из сети. Сборку выполняет машина разработки, которая должна иметь копию пакетов в кеше npm.

- Кеш заполняется любым онлайн-запуском `npm ci` с тем же `package-lock.json`.
- Проверка кеша: `npm cache verify`.
- Сборка комплекта с зависимостями: `node scripts/package-release.mjs --deps=npm`. Если пакета нет в кеше, сборка завершается кодом `RELEASE_DEPS_FAILED`; подключитесь к сети, выполните `npm ci` и повторите сборку.
- Путь кеша: `npm config get cache`. Его копию храните вместе с машиной сборки, чтобы сборка работала без сети.

## 9. Альтернатива: пользовательский юнит

Если системная служба не подходит, можно запускать службу как юнит пользователя. Изменения по сравнению с системным юнитом: файл в `~/.config/systemd/user/`, команды `systemctl --user`, без `User=` и `Group=`, `WantedBy=default.target`; данные и файл среды находятся в домашнем каталоге службы, файл среды принадлежит пользователю и имеет права 0600; для работы без входа нужен `loginctl enable-linger`. Изоляции от других приложений этого пользователя нет, поэтому по умолчанию используется системная служба.
