---
sidebar_position: 4
title: Collegare un laser
description: Collegare un laser GRBL, grblHAL, FluidNC, Marlin, Smoothieware o Ruida via USB o rete con la procedura guidata.
---

# Collegare un laser

KizamuBeam funziona con i laser il cui controller usa **FluidNC, GRBL, grblHAL, Marlin, Smoothieware o Ruida DSP**. Questo copre la maggior parte dei laser a diodo e dei laser CO₂ Ruida. I dettagli sono in [Compatibilità delle macchine](../reference/machine-compatibility.md).

## La procedura guidata Configurazione laser

Il modo più semplice è la procedura guidata: **Laser → Configurazione laser …**, o il pulsante nella finestra Laser. Al primissimo avvio dell’app si apre da sola. Ti guida in cinque passi dalla prima connessione a un primo lavoro di prova sicuro.

```mermaid
flowchart LR
  A[1. Connetti] --> B[2. Rileva]
  B --> C[3. Controlla]
  C --> D[4. Muovi]
  D --> E[5. Lavoro di prova]
```

1. **Connetti**: scegli un modello di dispositivo per il tuo laser o uno generico per il tuo controller, poi USB o rete, e connettiti. KizamuBeam non esegue mai l’homing durante la connessione.
2. **Rileva**: KizamuBeam chiede al controller firmware e versione e legge le sue impostazioni, come area di lavoro, scala della potenza e modalità laser.
3. **Controlla**: i problemi vengono elencati in modo chiaro, per esempio un’area di lavoro diversa, la modalità laser disattivata o l’homing senza finecorsa. Le impostazioni in KizamuBeam si applicano con un clic. Le modifiche al controller vengono solo proposte, insieme al comando per annullarle, e inviate solo dopo la tua conferma.
4. **Muovi**: la testa si muove in X e Y con il laser spento, e tu indichi dove è andata. Per un asse invertito viene proposta una correzione.
5. **Lavoro di prova**: un piccolo quadrato con un cerchio a bassa potenza, con anteprima e frame. Parte solo dopo che hai confermato materiale e messa a fuoco, frame, occhiali di protezione e aspirazione.

## USB

Collega il laser con un cavo USB, scegli **USB** nella procedura guidata o nella finestra Laser e seleziona la porta. Il baud rate si imposta nelle impostazioni del dispositivo (115200 per la maggior parte dei controller).

- **Windows**: alcuni controller richiedono un driver USB (spesso CH340 o CP210x) del produttore del laser.
- **Linux**: il tuo utente deve poter accedere alle porte seriali, vedi [Installazione](installation.md#linux).

## Wi-Fi / Rete

I controller con Wi-Fi o Ethernet, come FluidNC o Ruida DSP, si raggiungono in rete:

- **Telnet** sulla porta 23,
- **WebSocket** sulla porta 81 (FluidNC; se la 81 non risponde viene provata la 80), oppure
- **UDP** sulla porta 50200 (Ruida DSP; porta tastierino 50207). Il controller risponde sulla porta 40200 del tuo computer, quindi chiudi altri programmi laser come LightBurn o RDWorks prima di collegarti.

Inserisci l’indirizzo del controller, per esempio `192.168.1.50` o `fluidnc.local`, oppure lascia che KizamuBeam lo trovi con **Cerca …** accanto al campo dell’indirizzo.

### Cercare laser in rete

**Laser → Dispositivo → Dispositivi … → Cerca laser in rete …** (anche **Cerca in rete …** nel primo passo della procedura guidata di configurazione del laser e **Cerca …** accanto all’indirizzo nelle impostazioni del dispositivo) cerca i controller nella tua rete locale:

- **GRBL, grblHAL e FluidNC via Telnet** (porta 23 di default; puoi inserire altre porte, ad esempio `23, 8080-8082`),
- l’**interfaccia web di FluidNC** (porta 80, anche come `fluidnc.local`),
- i controller **Ruida** via porta UDP 50200,
- i controller dei **plugin driver** che includono una richiesta di riconoscimento: quelli installati e quelli del catalogo delle estensioni.

Per impostazione predefinita viene cercata l’intera rete del computer, con la sua vera maschera di rete (fino a 1022 indirizzi; in una rete più grande all’inizio solo la tua /24). Con **Intervallo IP** cerchi altri indirizzi (fino a 4096). Vengono elencati solo i controller che rispondono davvero, con firmware, versione e, se il controller la comunica, l’area di lavoro (GRBL `$130`/`$131`, dimensioni del piano Ruida). La ricerca chiede solo stato e versione: non muove mai la testa e non accende il laser, e a un controller che sta eseguendo un lavoro chiede solo lo stato.

**Aggiungi come dispositivo** crea un dispositivo con controller, indirizzo, porte e area di lavoro già compilati; per un indirizzo già configurato ci sono **Modifica** o **Seleziona**. Un controller trovato da un plugin driver non ancora installato mostra **Installa driver …**: installa l’estensione dal catalogo dopo la solita conferma e poi crea il dispositivo con quel driver. Nelle impostazioni del dispositivo **Acquisisci** inserisce indirizzo, porte e controller nel dispositivo che stai modificando.

:::note
La prima volta macOS chiede l’accesso alla rete locale. I controller Ruida rispondono sulla porta 40200 del computer; se un altro software laser o una connessione Ruida aperta la occupa, la finestra lo segnala e i controller Ruida potrebbero mancare.
:::

:::tip Wi-Fi instabile
Con FluidNC un lavoro può essere caricato sulla scheda SD o sulla memoria flash del controller ed eseguito da lì (**Laser → FluidNC**). Con Ruida, **Salva nel controller …** salva un lavoro `.rd` con nome nella memoria interna del controller. Un’interruzione della rete non ferma più il lavoro.
:::

## Più dispositivi

Ogni laser viene salvato come dispositivo con area di lavoro, connessione e impostazioni proprie. Puoi passare dall’uno all’altro in cima alla finestra Laser o in **Laser → Dispositivo → Dispositivi …**. Esistono modelli di dispositivo per molti laser diffusi (per esempio Swiitol, Ortur, Atomstack, Sculpfun, xTool, Creality Falcon, Two Trees, Longer, Comgrow, Snapmaker, OMTech e Ruida); l’area di lavoro mostra sempre il piano del dispositivo selezionato.

Se il produttore del tuo laser offre un file dispositivo LightBurn (`.lbdev` o un pacchetto `.lbzip`), importalo da **Laser → Dispositivo → Dispositivi … → Importa file dispositivo …**. KizamuBeam ne riprende nome, area di lavoro, controller, connessione, G-code iniziale e finale e macro; controlla le impostazioni prima del primo lavoro.

## Senza laser

La **KizamuBeam Virtual Machine** è un programma separato che si comporta come un controller FluidNC, GRBL o Ruida e mostra il lavoro in 3D, inciso su materiale virtuale. Scaricala dalla [pagina delle release](https://github.com/KizamuBeam/kizamubeam-vm/releases) e connettiti con il modello di dispositivo “KizamuBeam Virtual Machine”.
