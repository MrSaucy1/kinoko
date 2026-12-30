# Kinoko

Je eigen streamingdienst: een mediaserver met web-GUI, een Android-app en een
Android TV-app. Zwart en paars, Netflix-achtig, en gemaakt om met vrienden te
delen.

```
server/   Node.js-server (API, scanner, transcoding, samen kijken, koppelingen, muziek)
web/      Web-GUI: onboarding, kijken in de browser, beheer (geen build-stap)
app/      Flutter-app — één codebase, twee varianten: mobiel en tv
music/    Kinoko Music: de muziek-app (telefoon, Android Auto)
packages/ kinoko_core: code die beide apps delen (API-client, thema, inlogscherm)
install/  Proxmox-helperscript, installer en de root-beheerhulp
```

## Wat het kan

| | |
|---|---|
| **Films & series** | Scant mappen, herkent titels en afleveringen, leest technische details met ffprobe. |
| **Metadata** | Eerst lokale `.nfo`/posters, daarna open bronnen zonder sleutel (Cinemeta, Wikidata). Een TMDB-sleutel is optioneel (Nederlandse teksten, acteursfoto's). |
| **Slimme collecties** | Films die bij elkaar horen (MCU, Spider-Man, Toy Story…) worden automatisch gegroepeerd. |
| **Home** | Uitgelicht, verder kijken, aanbevelingen, rijen per genre, collecties. |
| **Versies** | Staat een film op meerdere (gekoppelde) servers, dan kiest Kinoko de hoogste bitrate; je ziet per versie van welke server hij komt en kunt zelf wisselen. |
| **Afspelen** | Kan het apparaat het bestand aan, dan speelt het origineel. Past alleen de verpakking of het geluid niet, dan blijft het beeld onaangeroerd en gaat het zonder omzetten van beeld naar HLS. Pas daarna wordt omgezet. De reden staat in de speler (Statistieken) en in Activiteit. De webspeler kent hoofdstukken, snelheid, slaaptimer, ondertitelstijl en sneltoetsen (`?`). |
| **Omzetten (transcoderen)** | Lagere kwaliteit wordt live omgezet (HLS) met VA-API, Quick Sync, NVENC of V4L2; valt terug op software. HDR wordt daarbij omgezet naar SDR. |
| **Samen kijken** | Uitnodigen via link of code; afspelen, pauzeren en spoelen is voor iedereen gelijk. Chat en emoji-reacties, ook voor gasten zonder account. |
| **Servers koppelen** | Koppellink maken, bij de ander plakken: elkaars bibliotheken verschijnen als eigen titels. |
| **Intro overslaan / volgende aflevering** | Intro's en aftiteling worden herkend via hoofdstukken en geluidsvergelijking binnen een seizoen. |
| **Ondertitels** | Ingebed, los bestand, of online zoeken en downloaden. |
| **Downloads** | In de mobiele app, hervatbaar, offline af te spelen. |
| **Watch Night** | Thema op basis van seizoen/feestdag en drie gedobbelde films. Samen stemmen: de winnaar start voor iedereen in de kamer. |
| **Lijsten** | Lijsten met een naam, te delen met andere gebruikers om te bekijken of samen te vullen. |
| **Jouw jaar** | Kinoko Wrapped: één jaaroverzicht voor video en muziek — uren, top-titels, genres, langste sessie, favoriete kijkdag, top-artiesten en -nummers. Privé, tot je zelf een deellink maakt. |
| **Android TV-startscherm** | De rijen "Verder kijken" en "Nieuw op Kinoko" op het startscherm van de tv. |
| **Widgets** | Android-widgets voor het startscherm: Kinoko Music met het huidige nummer, hoes en afspelen/pauzeren/volgende; Kinoko met "Verder kijken". |
| **Muziek** | Eigen muziekbibliotheek: tags en hoezen uit de bestanden, ontbrekende hoezen en artiestfoto's optioneel via MusicBrainz/Cover Art Archive/Wikidata. Albums, artiesten, genres, zoeken met typfouten, playlists (privé of gedeeld), likes, wachtrij en geschiedenis. Afspelen in het origineel of omgezet naar Opus/AAC (96/160/320 kbps). |
| **Kinoko Music** | Muziek-app in Spotify-stijl: home met dagmixen, zoeken, bibliotheek, album- en artiestpagina's, speler met wachtrij, shuffle/herhalen, liken, playlists maken en delen. Naadloos afspelen en overvloeien, volume gelijktrekken (ReplayGain), meescrollende songteksten, radio en doorspelen, offline downloads, aparte kwaliteit voor wifi en mobiel, scrobbelen naar ListenBrainz/Last.fm, en Kinoko Connect (afspelen overzetten naar een ander apparaat). Android Auto met spraakzoeken. |
| **Zoeken en bladeren** | Zoeken op titel, acteur en regisseur, ook zonder accenten en met typfouten. Alle titels zijn te sorteren en te filteren op genre, jaar, beoordeling, resolutie, bibliotheek en ongezien. |
| **Live tv** | Xtream Codes of M3U, één keer ingesteld door de beheerder. Met programmagids: van de provider of een XMLTV-adres. |
| **Archief** | Kanalen en playlists (YouTube, podcasts) bewaren met yt-dlp, periodiek bijgewerkt, in een eigen bibliotheek. yt-dlp installeer en update je vanuit het beheer. |
| **Casten** | "Afspelen op…": films, afleveringen en muziek afspelen op een Chromecast of een DLNA-apparaat (tv, versterker) in huis, vanuit web en apps. De server stuurt het apparaat aan. |
| **Opnemen** | Een programma uit de gids opnemen, één keer of als serie. Opnames komen in een eigen bibliotheek, met opslaglimiet en automatisch opruimen. |
| **Extra's** | Trailers, featurettes en making-ofs (`Extras/`, `Trailers/`, `Film-trailer.mkv`…) staan op de pagina van de titel. |
| **Nieuwe bestanden** | Mappen worden bewaakt: een nieuw of verwijderd bestand is binnen ongeveer een minuut verwerkt. De periodieke scan blijft als vangnet voor netwerkschijven. |
| **Voorkeuren per serie** | De gekozen audiotaal en ondertitel gelden vanzelf voor de volgende afleveringen. Ondertitels zijn per 0,1 s te verschuiven. |
| **Verder op een ander apparaat** | Pauzeer je ergens, dan vraagt een ander open apparaat of je daar verder wilt kijken. |
| **Limiet per gebruiker** | De beheerder stelt per account een maximale streamkwaliteit in. |
| **Back-ups** | Dagelijks een kopie van de database; in het beheer te maken, te downloaden en terug te zetten. |
| **Meldingen** | Webhooks (Discord of algemene JSON) bij een nieuwe titel, een kijker, een afgeronde scan of een fout. |
| **Kindermodus** | Leeftijdsclassificatie per titel (Kijkwijzer: AL/6/9/12/14/16/18, uit TMDB, Wikidata of `.nfo`). Per gebruiker een maximale leeftijd; alles daarboven is overal verborgen. Optioneel een eenvoudige home. |
| **Spoel-previews** | Voorbeeldplaatjes bij het spoelen in web, mobiel en tv; per bibliotheek aan te zetten. |
| **Activiteit** | Live in het beheer: wie wat kijkt (direct of omgezet, apparaat, voortgang), belasting van processor/videokaart en lopende omzettingen. Een stream is te stoppen met een bericht voor de kijker. |
| **Verzoeken** | Gebruikers vragen een film of serie aan, de beheerder keurt goed of af. Optioneel gaat een goedgekeurd verzoek door naar Radarr/Sonarr. |
| **Sonarr/Radarr-webhook** | Een geheim adres dat na een import meteen de betreffende map scant. |
| **Tweestapsverificatie** | Optioneel per account (TOTP, elke authenticator-app), met herstelcodes. De beheerder kan het verplichten voor beheerders. |
| **Rechten per bibliotheek** | Per gebruiker kiest de beheerder welke bibliotheken (en gekoppelde servers) zichtbaar zijn; de rest bestaat voor die gebruiker niet. |
| **Logboek** | Inlogpogingen, wijzigingen aan gebruikers en instellingen, koppelingen en updates; te filteren in het beheer. |
| **Apparaten** | Per account zie je waar je bent ingelogd en log je een apparaat uit; ongebruikte sessies verlopen vanzelf. |
| **Externe toegang** | Tailscale, Cloudflare Tunnel of eigen domein, in te stellen vanuit het beheer. |

## Installeren op Proxmox

Op de Proxmox-host, als root:

```bash
bash -c "$(curl -fsSL https://raw.githubusercontent.com/MrSaucy1/kinoko/main/install/kinoko-lxc.sh)"
```

Het script vraagt om container-ID, opslag, de map met je media en of de
videokaart doorgegeven moet worden, maakt een Debian-container en installeert
Kinoko. Open daarna `http://<ip>:8096` en doorloop de onboarding.

Al een Debian/Ubuntu-machine of -container? Dan alleen:

```bash
bash -c "$(curl -fsSL https://raw.githubusercontent.com/MrSaucy1/kinoko/main/install/install.sh)"
```

Beide scripts werken ook vanuit een `git clone`; dan wordt die checkout
geïnstalleerd. Een fork gebruiken: zet `KINOKO_REPO=https://github.com/<jij>/kinoko.git`
voor het commando.

**Let op bij een unprivileged container:** de mediamap wordt alleen-lezen
gekoppeld op `/mnt/media`; de bestanden moeten voor "anderen" leesbaar zijn.

Bijwerken kan via *Beheer → Algemeen → Kinoko bijwerken*.

De instellingen van de service (poort, datamap, `KINOKO_…`) staan in
`/etc/kinoko/kinoko.env`. Het installatiescript opnieuw draaien laat dat bestand
met rust; alleen een `KINOKO_PORT` die je op dat moment meegeeft vervangt de
poort. Na een wijziging: `systemctl restart kinoko`.

## Back-up en terugzetten

Kinoko maakt elke dag een back-up van de database in `KINOKO_DATA/backups`
(standaard `/var/lib/kinoko/backups`), en ook vlak voordat een nieuwe versie de
database aanpast. Er zitten accounts, voortgang, lijsten en instellingen in;
geen media, posters, ondertitels of spoel-previews.

**Terugzetten**: *Beheer → Back-ups → Terugzetten*, met een back-up uit de lijst
of een eigen bestand. Kinoko controleert het bestand, bewaart eerst de huidige
stand als back-up en herstart. Draait Kinoko niet als service (bijvoorbeeld met
`npm start`), dan staat er dat je het zelf moet stoppen en starten. Daarna logt
iedereen opnieuw in.

**Met de hand**, als het beheer niet meer opent:

```bash
systemctl stop kinoko
cd /var/lib/kinoko
mkdir -p oud && mv kinoko.db* oud/          # ook kinoko.db-wal en kinoko.db-shm
cp backups/kinoko-JJJJMMDD-UUMMSS.db kinoko.db
chown kinoko:kinoko kinoko.db
systemctl start kinoko
```

Laat nooit een oude `kinoko.db-wal` naast een teruggezette `kinoko.db` staan:
SQLite speelt die wijzigingen dan opnieuw af. Zelf `kinoko.db` kopiëren kan
alleen terwijl Kinoko netjes is gestopt; draait het nog, gebruik dan een back-up
uit het beheer.

## Mappen en bestandsnamen

De gewone namen van Plex, Jellyfin, Sonarr en Radarr werken:

```
Films/Titel (2009)/Titel (2009).mkv            ook met {tmdb-123}, [imdbid-tt1234567], {edition-Director's Cut}, - cd1
Series/Titel (2011)/Season 01/Titel S01E02.mkv      seizoensmappen in veel talen; Specials = seizoen 0
Series/Titel/Titel S01E01-E02.mkv                   meer afleveringen in één bestand
Series/Titel/Titel 2024-03-05.mkv                   programma's op datum
Anime/Titel/[Groep] Titel - 1015.mkv                doorlopende nummering
Titel (2009).nl.forced.srt, Titel (2009).en.sdh.srt, Subs/2_English.srt      losse ondertitels, ook later toegevoegd
```

- **Schijf of netwerkmap weg?** Kinoko verwijdert dan niets. Titels staan er als "niet beschikbaar" en alles gaat verder zodra de map terug is. Is een map ineens leeg of voor een groot deel weg, dan staat er een melding in *Beheer → Mappen*.
- Een los verwijderd bestand verdwijnt na 30 dagen uit de database (aan te passen). Wat iemand heeft bekeken of op een lijst zette, blijft bewaard tot je het zelf opruimt bij *Beheer → Nakijken*.
- **Hernoemen en verplaatsen** kan: voortgang, lijsten en likes gaan mee.
- **Niet herkend of verkeerd gekoppeld?** *Beheer → Nakijken*, of het tandwiel op de pagina van een titel. Wat je zelf invult of kiest, wordt vastgezet.

## Apps

De APK's staan bij de [release `latest`](../../releases/tag/latest):
`kinoko-vX.Y.Z.apk` (telefoon/tablet) en `kinoko-tv-vX.Y.Z.apk` (Android TV).
Bij de eerste start vul je het adres van je server in.

Voor muziek is er een eigen app: `kinoko-music-vX.Y.Z.apk`. Die speelt door op
de achtergrond, met bediening in de melding, op het vergrendelscherm en via
koptelefoon- of Bluetooth-knoppen.

De apps worden door GitHub Actions gebouwd (`.github/workflows/build.yml`).

### Kinoko Music in de auto (Android Auto)

Kinoko Music komt niet uit de Play Store, en Android Auto toont standaard
alleen apps die daar vandaan komen. Eén keer instellen op je telefoon:

1. Open de instellingen van **Android Auto** (Instellingen → Verbonden apparaten → Android Auto, of zoek op "Android Auto").
2. Scroll naar beneden en tik **tien keer op "Versie"**, tot er staat dat de ontwikkelaarsinstellingen aan zijn.
3. Tik rechtsboven op de drie puntjes → **Ontwikkelaarsinstellingen**.
4. Zet **Onbekende bronnen** aan.
5. Verbind je telefoon opnieuw met de auto. Kinoko Music staat nu bij de media-apps.

In de auto blader je door Home, Playlists, Albums, Artiesten en Gelikete
nummers, en werkt spraak: "speel Queen af op Kinoko Music".

## Ontwikkelen

```bash
cd server && npm install
KINOKO_DATA=./data npm start        # http://localhost:8096
npm test

cd app && flutter pub get && flutter analyze && flutter test
cd music && flutter pub get && flutter analyze && flutter test
```

Instellingen via omgevingsvariabelen: `KINOKO_PORT`, `KINOKO_DATA`,
`KINOKO_FFMPEG`, `KINOKO_FFPROBE`. Start iets anders dan systemd of Docker Kinoko
vanzelf opnieuw, zet dan `KINOKO_RESTART=auto`, zodat terugzetten zelf herstart
(`manual` voor het omgekeerde).

## fail2ban / CrowdSec

Bij elke mislukte inlogpoging schrijft Kinoko precies één regel naar het
logboek van de service (`journalctl -u kinoko`):

```
kinoko: auth failure ip=203.0.113.7 reason=password
```

`reason` is `password`, `totp` of `throttled`. In de regel staat niets wat de
bezoeker zelf heeft ingetypt. Een kant-en-klaar filter en een voorbeeld-jail
staan in `install/fail2ban/`:

```bash
cp install/fail2ban/kinoko.conf  /etc/fail2ban/filter.d/kinoko.conf
cp install/fail2ban/kinoko.local /etc/fail2ban/jail.d/kinoko.local
systemctl restart fail2ban
```

Staat Kinoko achter een reverse proxy op een andere machine, dan gelooft Kinoko
het doorgegeven adres alleen als die proxy op het lokale netwerk staat. Voor een
proxy elders: zet `KINOKO_TRUST_PROXY` op het adres van die proxy.

Kinoko accepteert WebSockets (Samen kijken, meldingen) alleen van pagina's op
zijn eigen adres. Laat de proxy daarom de oorspronkelijke `Host` doorgeven
(nginx: `proxy_set_header Host $http_host;`) of vul je adres in bij Beheer → Toegang
van buiten. Luistert de proxy op een andere poort dan 80 of 443, gebruik dan niet
`$host`: daar ontbreekt de poort in, en dan weigert Kinoko de verbinding. De poort
apart meesturen mag ook (`proxy_set_header X-Forwarded-Port $server_port;`). Gaat
dit mis, dan staat er een melding met de oplossing in het beheer. Gebruik je meer adressen, zet de andere dan met komma's ertussen in
`KINOKO_ORIGINS`. Weigert Kinoko een verbinding, dan staat het adres in het
logboek van de service.

## Goed om te weten

- Lopende opnames tellen mee voor de opslaglimiet. Een opname begint alleen met minstens 1 GB vrije schijfruimte en pauzeert onder 0,5 GB; wat er al is blijft bewaard.
- Een apparaat dat 90 dagen niet is gebruikt, wordt vanzelf uitgelogd (aan te passen in Beheer → Algemeen). Onder Apparaten zie je waar je bent ingelogd en log je een apparaat uit.
- Posters en afbeeldingen zijn zonder inloggen op te vragen; al het andere vraagt een account, een gast-token of een tijdelijke afspeellink.
- Afspeel- en downloadlinks horen bij de sessie waarvoor ze zijn gemaakt. Ze stoppen meteen als je dat apparaat uitlogt, het account verdwijnt of de toegang tot de titel vervalt.
- Houd gekoppelde servers op dezelfde versie: werk ze **allebei** bij. Zolang de kijkende server nog een oude versie heeft, laat die bij het wisselen van kwaliteit de vorige omzetting niet los en kan de andere server ongeveer een minuut "druk" melden.
- Streams en afbeeldingen van een gekoppelde server lopen via je eigen server. Wat die server aanlevert wordt gecontroleerd; twee servers in hetzelfde thuisnetwerk koppelen kan gewoon, maar niet met `localhost` als adres.
- **Gasten bij Samen kijken** zien nooit meer dan wie de kijksessie begon en kunnen niets downloaden. Mag iemand met een account op je server een titel niet zien (kindermodus, afgeschermde bibliotheek), dan staan gasten voor die titel uit tot de host ze in het zijpaneel toelaat. Helemaal uitzetten kan in Beheer → Algemeen.
- **Omzettingen** hebben een maximum: standaard de helft van het aantal processorkernen (minstens 2), met een videokaart het aantal kernen (minstens 4), en hooguit 3 per gebruiker. Muziek wacht in een rij. Aanpassen kan in Beheer → Omzetten, stoppen in Beheer → Activiteit. Alleen de verpakking aanpassen telt voor een kwart mee, ook binnen de grens per gebruiker, en wie samen kijkt in dezelfde kwaliteit deelt één omzetting.
- HDR (PQ/HLG) wordt bij transcoderen omgezet naar SDR: op VA-API met `tonemap_vaapi`, anders in software met `zscale`+`tonemap` (ffmpeg met libzimg, standaard op Debian/Ubuntu). Kan dat op jouw ffmpeg niet, dan valt Kinoko terug op omzetten zonder tonemapping. Direct afspelen blijft HDR.
- Live tv in de browser werkt alleen bij providers die HLS aanbieden; in de apps speelt alles.
- Bronnen: This product uses the TMDB API but is not endorsed or certified by TMDB. Verder Cinemeta, Wikidata, MusicBrainz en OpenSubtitles.
