---
sidebar_position: 19
title: Plugin driver
description: Collega un controller laser che KizamuBeam non supporta di serie, con un plugin driver da un'estensione.
---

# Plugin driver

KizamuBeam parla da solo con FluidNC, GRBL, grblHAL, Marlin, Smoothieware, xTool via USB e i controller Ruida (vedi [Compatibilità delle macchine](../reference/machine-compatibility.md)). Un **plugin driver** aggiunge un altro controller senza una nuova versione dell'app. Arriva come [estensione](../extensions/index.md) (file `.kzp`), dal catalogo oppure direttamente da chi lo ha scritto.

Il driver si limita a tradurre: trasforma i comandi e i lavori di KizamuBeam nei byte che il controller capisce, e le risposte del controller di nuovo in stato e posizione. Tutto ciò che protegge te e la macchina resta in KizamuBeam: la connessione, **Arresta**, il controllo dell'area di lavoro e il blocco del laser.

## Configurare un dispositivo con un driver

1. Installa l'estensione che contiene il driver: **File → Estensioni …**, poi **Installa** nel catalogo, oppure **Installa …** con un file `.kzp`.
2. Apri **Laser → Dispositivo → Impostazioni dispositivo …** (o crea prima un nuovo dispositivo).
3. Imposta **Firmware** su **Plugin driver**.
4. Scegli il driver in **Driver**. L'elenco mostra tutti i driver installati con il nome della loro estensione. Scegliendo un driver vengono inseriti il suo **Baud rate** e la sua **Porta di rete** abituali.
5. Scegli la connessione: una porta seriale (USB), **USB (diretto, plugin driver)** per i controller senza porta seriale (vedi sotto) oppure **Rete** con l'indirizzo del controller. In rete è il driver a decidere se usare TCP o UDP.
6. Se il driver ha impostazioni proprie (per esempio l'angolo in cui si trova l'origine della macchina), compaiono sotto la porta. Vengono salvate con questo dispositivo.
7. Controlla l'area di lavoro, poi connettiti nella finestra Laser.

Per un controller in rete si fa prima se il suo driver include una richiesta di riconoscimento: **Cerca laser in rete** (vedi [Collegare un laser](../getting-started/connect-laser.md)) chiede anche con i driver installati e con quelli del catalogo e crea il dispositivo con driver, indirizzo e porta già compilati. Un driver non ancora installato viene prima installato, dopo la solita conferma.

La nota in fondo alla sezione del driver dice da dove viene il driver e se il laser può accendersi.

Se il dispositivo segnala che il driver non è installato o è disattivato, reinstalla o riattiva la sua estensione in **File → Estensioni …**. Nel frattempo il dispositivo conserva le sue impostazioni.

## Dispositivi USB senza porta seriale

Alcuni controller, ad esempio le schede di molti marcatori galvo, non compaiono come porta seriale. Un driver per questi comunica direttamente con il dispositivo USB. Con un driver del genere, **Connessione** offre **USB (diretto, plugin driver)** e la finestra Laser elenca per nome i dispositivi collegati supportati dal driver.

- Lascia vuoto **Dispositivo USB** nelle impostazioni del dispositivo per usare il primo dispositivo collegato supportato dal driver. Con più dispositivi uguali, scegline uno con **Cerca …**: viene salvato con il suo numero di serie.
- **Windows:** il dispositivo richiede il driver WinUSB. Installalo una volta con [Zadig](https://zadig.akeo.ie/) (scegli il dispositivo, poi *WinUSB*). Finché è installato il driver del produttore (ad esempio quello di EZCAD), KizamuBeam non può aprire il dispositivo; dopo il passaggio a WinUSB non può più farlo il software del produttore, finché non ripristini il suo driver.
- **Linux:** spesso gli utenti normali non possono aprire i dispositivi USB. Aggiungi una regola udev con l'ID del produttore e del prodotto (indicati nelle impostazioni del dispositivo), ad esempio `/etc/udev/rules.d/70-kizamubeam.rules` con `SUBSYSTEM=="usb", ATTR{idVendor}=="9588", ATTR{idProduct}=="9899", MODE="0666"`, poi esegui `sudo udevadm control --reload` e ricollega il dispositivo.
- **macOS** non richiede configurazione. Chiudi gli altri programmi che usano il dispositivo.
- L'USB diretto è disponibile solo nell'app desktop, non in KizamuBeam Mobile.

## Il blocco del laser

Un driver del catalogo firmato può accendere il laser subito; il dialogo del dispositivo mostra **Dal catalogo firmato: il laser è sbloccato**. Eccezione: i driver contrassegnati come **sperimentali** non sono ancora stati provati su una macchina reale. Partono con il laser spento come un driver da file, anche dal catalogo.

Qualsiasi altro driver, per esempio uno installato da un file, parte **a laser spento**. Puoi connetterti, leggere lo stato, spostare la testa a passi o a una posizione, fare l'azzeramento e il frame (i frame girano sempre a laser spento), ma ogni lavoro con potenza laser viene rifiutato. Così puoi verificare che il driver porti la testa nei punti giusti prima che possa bruciare qualcosa.

Quando ti fidi del driver:

1. Spunta **Sblocca laser** nelle impostazioni del dispositivo.
2. Leggi l'avviso e confermalo.

Lo sblocco vale solo per questo dispositivo. Viene annullato quando scegli un altro driver e non viene mai preso da un modello di dispositivo o da un'estensione, quindi un file scaricato non può sbloccare il laser al posto tuo.

## Cosa funziona con un driver

Cosa può fare un driver dipende dal controller e dal driver. KizamuBeam offre solo ciò che il driver dichiara di supportare:

- **Connessione** e **stato** con posizione (la testa nell'area di lavoro), **spostamento a passi**, **spostamento a una posizione**, **azzeramento**, **Pausa** e **Riprendi**.
- **Frame** e **Frame del contorno**, angolo per angolo e a laser spento. Alcuni driver lasciano che sia il controller a tracciare il frame, per esempio con il puntatore rosso di un laser galvo o con l'anteprima di un LaserPecker.
- **Avvia** un lavoro. KizamuBeam lo controlla prima rispetto all'area di lavoro, poi lo passa al driver e osserva lo stato finché il controller ha finito. Alcuni controller non riportano alcuno stato (per esempio le schede NewlyDraw): allora il lavoro si considera finito dopo il tempo stimato dal driver. **Stop** funziona comunque.
- **Salvare il lavoro come file**: se il driver sa codificare i lavori, il pulsante **Salva** nella finestra Laser mostra il tipo di file del controller invece di “G-Code” e scrive un file da copiare sulla chiavetta USB del controller o da aprire nel suo software.

Non disponibili con i driver:

- **Prova di accensione**: per i driver non c'è un comando di accensione.
- **Macro**, G-code personale nel flusso laser e G-code digitato nella console: il controller non parla G-code. KizamuBeam li salta con una nota.
- **Inizia da → Origine utente** al momento si comporta come **Posizione attuale**: prima del lavoro la testa non va all'origine utente.

Il driver gira nella connessione macchina di KizamuBeam, quindi funziona anche quando controlli il laser [tramite un altro computer](remote-control.md); installalo sul computer a cui è collegato il laser.

## Arresta

**Arresta** non passa mai dal driver. KizamuBeam invia direttamente al controller una sequenza di byte fissa che il driver ha dichiarato in anticipo. Funziona anche se il driver si blocca, va in crash o impiega troppo. Se un driver segnala un errore durante un lavoro, o il controller smette di rispondere, KizamuBeam invia la sequenza di arresto e termina il lavoro.

L'arresto viene inviato una volta. Come con ogni laser, tieni a portata di mano l'arresto di emergenza della macchina.

## Prima del primo lavoro

Un driver scritto da altri di solito è stato provato solo sulla loro macchina. Prima di sbloccare il laser:

1. Connettiti e verifica che stato e posizione della testa in KizamuBeam corrispondano alla macchina.
2. Sposta la testa nelle quattro direzioni e controlla i versi.
3. Fai il **Frame** di un piccolo disegno in ogni angolo dell'area di lavoro e controlla che la testa resti dentro il piano.
4. Se il driver sa salvare file di lavoro, salva un piccolo lavoro e, se possibile, aprilo nel software del controller.

Poi sblocca il laser ed esegui una piccola prova a bassa potenza, con il coperchio chiuso, occhiali protettivi e aspirazione accesa, e resta vicino alla macchina.

Puoi provare un driver anche senza laser: la [Macchina virtuale](virtual-machine.md) emula alcuni controller, per esempio Ruida.

## Risoluzione dei problemi

| Problema | Cosa fare |
|---|---|
| **Plugin driver** non offre nessun driver | Nessun driver è installato, oppure la sua estensione è disattivata. Controlla **File → Estensioni …**. |
| **USB: nessun dispositivo compatibile trovato** | Il dispositivo è spento, non collegato o non è supportato dal driver. Su Windows controlla anche che usi il driver WinUSB (vedi sopra). |
| Un dispositivo USB non si apre | Windows: installa WinUSB con Zadig. Linux: aggiungi la regola udev. Ovunque: chiudi il software del produttore. |
| La connessione viene rifiutata subito | Porta, baud rate o indirizzo sbagliati, oppure un altro programma occupa la porta. Chiudi il software del produttore e controlla i valori proposti dal driver. |
| Connesso, ma nessuna posizione | Il driver non legge lo stato, oppure il controller non risponde. Senza stato KizamuBeam non sa quando un lavoro è finito. Chiedi all'autore del driver. |
| Un lavoro viene rifiutato perché il laser è bloccato | Il driver non viene dal catalogo firmato. Sblocca il laser nelle impostazioni del dispositivo (vedi sopra). |
| Un lavoro viene rifiutato perché è fuori dall'area di lavoro | Sposta il disegno sul piano, oppure controlla l'area di lavoro e l'impostazione dell'origine del driver. |
| Un errore del driver nella console | Il driver ha fallito o ha impiegato troppo. Annota cosa hai fatto e segnalalo all'autore insieme al testo della console. |
| Il lavoro si interrompe perché il controller non conferma | Il controller non ha confermato i dati in tempo: controlla cavo o rete e riprova. |

I problemi con un driver vanno prima al suo autore; i dettagli dell'estensione in **File → Estensioni …** mostrano da dove viene.

## Scrivere un driver

I driver si scrivono in JavaScript/TypeScript o Rust (WebAssembly). La [guida ai plugin driver](https://github.com/KizamuBeam/kizamubeam-plugins/blob/main/docs/driver-development.md) (in inglese) spiega come scriverne, provarne e pubblicarne uno, e le [note per sviluppatori](https://github.com/KizamuBeam/kizamubeam/blob/main/docs/driver-plugins.md) descrivono il contratto esatto.
