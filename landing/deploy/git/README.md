# Выкладка через `git push`

Код хранится у вас на компьютере и в git-репозитории на сервере. GitHub не нужен.

После каждого `git push` сервер сам:

1. кладёт новую версию в `/opt/see` (ваш `.env` не трогает);
2. пересобирает и перезапускает контейнеры;
3. до минуты ждёт, пока API и сайт начнут отвечать;
4. если не дождался, возвращает предыдущую рабочую версию.

Выкладки идут по одной, журнал лежит в `~/see.git/deploy.log`.

## 1. Настроить сервер (один раз)

Нужны Ubuntu, пользователь с sudo (не root) и вход по SSH-ключу.

С вашего компьютера (PowerShell):

```powershell
scp .\deploy\git\server-setup.sh deploy@IP_СЕРВЕРА:~/
ssh deploy@IP_СЕРВЕРА
```

На сервере:

```bash
bash ~/server-setup.sh
```

Скрипт поставит git и Docker, создаст репозиторий `~/see.git` и файл `/opt/see/.env`.
Он спросит адрес сайта и данные входа через Google (как их получить, написано в шаге 2
[`DEPLOY.md`](../DEPLOY.md)), а пароль базы придумает сам.

Если в конце скрипт попросит перелогиниться, выйдите (`exit`) и зайдите снова.

Затем подключите домен и HTTPS по шагу 4 из [`DEPLOY.md`](../DEPLOY.md).

## 2. Выложить с компьютера (Windows)

Если git ещё не установлен:

```powershell
winget install --id Git.Git -e
git config --global user.name "Ваше имя"
git config --global user.email "you@example.com"
```

Первый раз, из папки проекта:

```powershell
Set-ExecutionPolicy -Scope CurrentUser RemoteSigned   # разрешить запуск своих скриптов
.\deploy\git\deploy.ps1 -Server deploy@IP_СЕРВЕРА      # если SSH не на 22 порту, добавьте -Port 2222
```

Потом после любых изменений:

```powershell
.\deploy\git\deploy.ps1 -Message "что изменилось"
```

Скрипт сохранит изменения в git, проверит, что `.env` с паролями туда не попал,
покажет ход сборки на сервере и в конце напишет «Готово» или «Деплой не прошёл».

То же самое вручную: `git add -A`, `git commit -m "..."`, `git push prod main`.

## Полезные команды на сервере

```bash
cat /opt/see/.deployed                     # какая версия сейчас запущена
tail -20 ~/see.git/deploy.log              # последние выкладки
cd /opt/see && docker compose ps           # состояние контейнеров
cd /opt/see && docker compose logs -f api  # логи API в реальном времени
```
