#!/bin/bash
# Starter Proton Bridge i en tmux-session, så kommandolinjen kan åbnes fra
# Home Assistant (Åbn web-UI). Alt gemmes under /data, så login overlever genstart.
set -u
export HOME=/data
export GNUPGHOME=/data/.gnupg
export PASSWORD_STORE_DIR=/data/.password-store
KEY_NAME="Proton Bridge (Home Assistant)"

mkdir -p "$GNUPGHOME" && chmod 700 "$GNUPGHOME"

# Nøglering til bridgens hemmeligheder: en gpg-nøgle uden adgangskode + pass
if [ ! -f "$PASSWORD_STORE_DIR/.gpg-id" ]; then
  echo "[proton-bridge] Opretter nøglering (første start) ..."
  gpg --batch --passphrase '' --quick-gen-key "$KEY_NAME" default default never
  pass init "$KEY_NAME"
fi

# Bridge lytter kun på 127.0.0.1:1143 (IMAP) og :1025 (SMTP).
# Send dem videre på 143 og 25, så andre add-ons og netværket kan nå dem.
socat TCP4-LISTEN:143,fork,reuseaddr TCP:127.0.0.1:1143 &
socat TCP4-LISTEN:25,fork,reuseaddr TCP:127.0.0.1:1025 &

# Kommandolinjen i Home Assistant: ttyd på 127.0.0.1, og kun Home Assistants
# ingress (172.30.32.2) må forbinde til port 8099.
ttyd -i lo -p 7681 -W -t titleFixed="Proton Bridge" tmux attach -t bridge &
socat TCP4-LISTEN:8099,fork,reuseaddr,range=172.30.32.2/32 TCP:127.0.0.1:7681 &

tmux new-session -d -s bridge -x 200 -y 50 \
  "while true; do bridge --cli; echo 'Bridge stoppede, starter igen om 5 sekunder ...'; sleep 5; done"

cat <<INFO
[proton-bridge] Bridge kører.
[proton-bridge] Log ind: åbn add-on'et i Home Assistant og tryk "Åbn web-UI", skriv login og følg trinene.
[proton-bridge] Skriv derefter info for at se brugernavn og adgangskode til IMAP/SMTP.
[proton-bridge] Fra MSP-portalen: IMAP-server $(hostname), port 143, STARTTLS, acceptér selvsigneret certifikat.
[proton-bridge]                    SMTP-server $(hostname), port 25, acceptér selvsigneret certifikat.
INFO

# Hold add-on'et kørende, så længe tmux-sessionen findes
while tmux has-session -t bridge 2>/dev/null; do sleep 15; done
echo "[proton-bridge] tmux-sessionen stoppede" >&2
exit 1
