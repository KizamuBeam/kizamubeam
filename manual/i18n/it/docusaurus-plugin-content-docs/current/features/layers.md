---
sidebar_position: 5
title: Livelli e impostazioni di taglio
description: Come funzionano i livelli, le modalità Linea e Riempimento e tutte le impostazioni di taglio, dalle passate alle linguette, alle entrate e ai sotto-livelli.
---

# Livelli e impostazioni di taglio

## Il colore è il livello

Ogni oggetto appartiene a un livello, e ogni livello ha un colore della tavolozza in basso (00–29, più i livelli strumento T1 e T2). Fai clic su un colore della tavolozza per spostare la selezione su quel livello.

Il livello contiene **tutte le impostazioni laser**. Gli oggetti, immagini comprese, non hanno mai una velocità o una potenza proprie: per lavorare qualcosa in modo diverso, mettilo su un altro livello. Così un livello è una fase del lavoro, e le stesse impostazioni valgono per tutto ciò che contiene.

La finestra **Tagli / Livello** elenca i livelli in uso con modalità, velocità, potenza, air assist e uscita. I valori si modificano direttamente nella tabella; trascina le righe per cambiare l’ordine in cui vengono lavorati i livelli.

## Modalità

| Modalità | Cosa succede |
|---|---|
| **Linea** | Il laser segue i contorni: taglio e marcatura. |
| **Riempimento** | Le forme chiuse vengono incise riga per riga (o ad anelli con il riempimento a offset). Le linee aperte vengono saltate. |

Le immagini possono stare su qualsiasi livello. La tabella mostra allora “+ Immagine”, e la finestra del livello riceve una sezione **Immagine** con intervallo tra le linee e impostazioni immagine. Ogni immagine mantiene la propria modalità immagine (vedi [Immagini e ricalco](images.md)); velocità e potenza vengono dal livello.

## Livelli strumento T1 e T2

T1 e T2 non vengono mai lavorati. Usali per linee di costruzione, il contorno di un pezzo, immagini della fotocamera da ricalcare o il percorso di un testo su percorso che non vuoi tagliare.

## Uscita e visibilità

- L’**uscita** decide se un livello viene lavorato. Livelli e oggetti nascosti vengono comunque lavorati se la loro uscita è attiva; KizamuBeam te lo segnala prima del lavoro.
- Nella [finestra Oggetti](objects-pages.md) i singoli oggetti si possono impostare su **Non incidere**: restano visibili (sbiaditi) ma non vengono lavorati, non finiscono nel G-code e non vengono controllati.

## Impostazioni di taglio

Un doppio clic su un livello (nella tabella o nella tavolozza) apre le sue **Impostazioni di taglio**. Le schede in alto passano dal livello ai suoi [sotto-livelli](#sotto-livelli). Le impostazioni sono raggruppate in sezioni richiudibili: **Generali** (nome, modalità, velocità, potenza, passate e uscita), **Geometria** (offset kerf e posizione del fuoco), **Linea** o **Riempimento**, **Immagini**, **Taglio immagine (opzionale)** e **Aspetto in 3D**. I campi visibili dipendono dalla modalità.

### Tipo di livello {#layer-type}

**Tipo** dice cosa fa il livello sul pezzo: **Taglia**, **Incidi** o **Marca**. **Automatico** (il predefinito) decide come prima in base alla modalità e ai sotto-livelli. I livelli Incidi e Marca non tagliano mai fino in fondo, nemmeno con forme chiuse: la [vista 3D](construction-3d.md#3d-view) li incide sulla parte sottostante, la verifica del progetto non li considera tagli e il [nesting](arranging.md) li sposta insieme alla parte su cui si trovano. Il G-code non cambia. Il tipo viene salvato nel progetto e nelle voci della libreria dei materiali.

### Comuni a tutte le modalità

| Impostazione | Significato |
|---|---|
| **Velocità (mm/min)** | Avanzamento con il laser acceso. |
| **Potenza max (%)** / **Potenza min (%)** | La potenza del livello. La potenza min si usa dove la potenza viene abbassata: nelle rampe di potenza e per i toni più chiari delle immagini in scala di grigi. |
| **Passaggi** | Quante volte il livello viene ripetuto. |
| **Air Assist** | Attiva l’aria compressa (M8 o M7) per questo livello. |
| **Offset Z (mm)** e **Più in profondità per passaggio (mm)** | Solo con asse Z motorizzato: sposta il fuoco rispetto all’altezza iniziale e scendi a ogni passaggio. |
| **Materiale** | Collega il livello a una voce della libreria dei materiali; usato anche dalla vista 3D e dalla calibrazione dell’accoppiamento. |

### Linea

| Impostazione | Significato |
|---|---|
| **Offset kerf (mm)** | Sposta il taglio verso l’esterno sui contorni esterni e verso l’interno sui fori, così i pezzi mantengono la misura nominale. Di solito metà della larghezza di taglio. |
| **Linguette** | Lascia piccoli ponti non tagliati perché i pezzi non cadano: numero per forma o distanza, larghezza della linguetta, eventualmente senza forme interne. **Max linguette per forma** e **Min linguette per forma** limitano il numero (0 = illimitato). **Potenza linguetta (%)** sopra 0 taglia le linguette a potenza ridotta invece di spegnere il laser. **Rimuovi linguette** elimina le linguette automatiche di questo livello. |
| **Perforazione** | Taglia una lunghezza data, poi lascia uno spazio, per bordi a strappo o linee di piega. |
| **Entrata / Uscita** | Una linea inclinata o un arco verso il contorno e fuori da esso, sempre sul lato di scarto, così il punto iniziale non lascia segni sul pezzo. |
| **Sovrataglio (mm)** | Prosegue oltre il punto iniziale per essere sicuri che il contorno sia chiuso. |
| **Rampa di potenza** | Abbassa la potenza verso gli angoli (da un cambio di direzione impostabile) per evitare bruciature, eventualmente anche all’inizio e alla fine di ogni taglio. |
| **Pausa** | **Pausa iniziale** e **Pausa finale** (ms) prima e dopo ogni taglio lasciano assestare la testa. Con **Sfondamento (Cut-Through)** il raggio si accende durante la pausa iniziale alla **Potenza di sfondamento**, così il materiale spesso viene forato in modo affidabile. Smoothieware fa solo la pausa senza raggio, i controller Ruida non fanno pause. |
| **Linee duplicate** | Rimuove le linee sovrapposte prima del taglio, così nulla viene tagliato due volte. |

### Riempimento

| Impostazione | Significato |
|---|---|
| **Intervallo tra le linee (mm)** o **Linee per pollice** | Distanza tra le linee di riempimento. |
| **Angolo di scansione (°)** | Direzione delle linee: 0° orizzontale, 90° verticale. |
| **Tratteggio incrociato** | Un secondo passaggio ruotato di 90°. |
| **Bidirezionale** | Lavora in entrambe le direzioni (più veloce). |
| **Overscan (%)** | Supera i bordi con il laser spento, così la testa è a piena velocità quando si accende. Evita bordi più scuri. |
| **Stile riempimento** | **Riga per riga**, **Riempimento a offset** (anelli che seguono il contorno verso l’interno) o **Effetto** (vedi sotto). |

#### Riempimento effetto

Con lo stile **Effetto** il laser segue un lungo percorso nella forma invece di procedere riga per riga: un **labirinto**, una **curva che riempie lo spazio** (Hilbert o Peano), una **spirale** (rotonda, quadrata o doppia), **onde** (sinusoide, zigzag o quadra) o **archi di Truchet**. Con meno potenza o più velocità rispetto a un’incisione piena si ottiene una texture visibile. L’anteprima sopra i campi mostra il motivo su una piccola lastra di esempio con l’intervallo reale.

| Impostazione | Significato |
|---|---|
| **Motivo** | Il percorso che segue il laser. Le estensioni possono aggiungere altri motivi. |
| *Opzioni del motivo* | Dipendono dal motivo, per esempio angoli arrotondati per il labirinto o ampiezza e lunghezza d’onda per le onde. |
| **Seme** | I motivi casuali (labirinto, archi di Truchet) cambiano con ogni seme e restano uguali con lo stesso seme. **Rigenera** ne sceglie uno nuovo. |
| **Variazione di potenza** | **Nessuna variazione**, **Rumore** (macchie della dimensione indicata), **Impulso lungo il percorso** (da debole a forte e ritorno sulla distanza indicata), **Anelli** attorno al centro o **Gradiente** in una direzione. La potenza varia allora tra **Potenza min.** e **Potenza max.** del livello. |
| **Intervallo** | Distanza tra linee vicine del motivo. Per intervalli grossi e fini vedi sotto. |

Ci sono due modi di usare il riempimento effetto:

- **Come motivo visibile** con un intervallo da circa **1 mm**. Il motivo si legge come un disegno; con meno potenza che per un’incisione piena e una variazione di potenza ottiene zone chiare e scure. Esempio su compensato con laser a diodo: labirinto, 1 mm, gradiente a 30°, potenza dal 10 % al 30 %. Al 10 % le linee quasi spariscono, quindi scegli il minimo un po’ sopra la potenza alla quale il materiale inizia appena a marcare.
- **Come texture superficiale** con un intervallo fine di **0,1–0,2 mm**. Il motivo riempie quasi tutta l’area, ma i molti cambi di direzione lasciano una superficie lucida con una texture percepibile al tatto, diversa da un’incisione riga per riga. Richiede molto più tempo di un intervallo grosso.

Gli intervalli intermedi (circa 0,5 mm) tendono a sembrare sfocati, perché le linee vicine si uniscono.

Sui laser con potenza dinamica (M4) la potenza segue la velocità reale, quindi variare la potenza funziona meglio che cambiare la velocità. Se un motivo manca (un’estensione è stata rimossa), il livello viene inciso riga per riga e il lavoro lo segnala.

**Valori predefiniti** riporta i campi ai valori predefiniti della modalità scelta.

### Immagini e taglio immagine {#images-and-image-cut}

Se il livello contiene immagini, la sezione **Immagini** mostra le impostazioni raster del livello e un pulsante per regolare l'immagine. In **Taglio immagine (opzionale)** il livello può anche ritagliare le sue immagini dopo averle incise, con impostazioni di linea proprie: prima vengono incise tutte le immagini del livello, poi tagliati tutti i loro contorni. Ogni immagine viene tagliata lungo il suo bordo visibile oppure lungo una forma chiusa che le assegni con **Assegna contorno di taglio immagine** nel menu contestuale (seleziona immagine e forma). Vedi [Immagini e ricalco](images.md#editing-images).

## Sotto-livelli

**+ sotto-livello** aggiunge altre lavorazioni sulle stesse forme, ognuna con modalità, velocità, potenza, passaggi e impostazioni proprie. Un uso classico è “riempi, poi taglia il contorno” su un solo livello. I sotto-livelli vengono eseguiti dopo il livello stesso e si possono disattivare uno per uno.

## Aspetto in 3D

**Aspetto in 3D** stabilisce come appaiono i pezzi del livello nella [vista 3D](construction-3d.md): 21 materiali dal compensato all’ardesia, all’acrilico e all’alluminio anodizzato, ognuno con un colore proprio facoltativo.

## Libreria dei materiali

La finestra **Materiale** conserva impostazioni collaudate per materiale e spessore e le applica a un livello con un clic. Vedi [Materiali e test](materials-tests.md).

## Impostazioni predefinite dei livelli

L’ingranaggio a destra nella fila di pulsanti di **Tagli / Livello** (anche in **Modifica → Impostazioni … → Area di lavoro e aggancio**) apre le **Impostazioni predefinite dei livelli**: con quali impostazioni inizia ogni livello 00–29.

- **Categorie**: *Taglia*, *Incidi* e *Marca* sono integrate (si possono ripristinare ma non eliminare); le tue le crei con **Nuovo** o **Duplica**. Ogni categoria ha un tipo, una modalità (linea, riempimento o riempimento + linea come sotto-livello), velocità, potenza, passate e le altre impostazioni comuni. **Dal livello attivo** e **Dalla libreria** copiano tutte le impostazioni in una volta, anche linguette, perforazione e stile di riempimento.
- **Livelli**: scegli una categoria per ogni livello 00–29. Con **Applica ai nuovi progetti** attivo, ogni nuovo progetto (Nuovo, nuova scheda, chiusura dell’ultima scheda, primo avvio) inizia con questi livelli. I file aperti non cambiano mai.
- **Applica a questo progetto** imposta i livelli del progetto aperto sulle loro categorie in un solo passo di annullamento ed elenca i livelli usati che sono cambiati. Un livello i cui valori cambiano riprende il nome standard (C03) e perde il collegamento alla voce della libreria. I livelli con immagini restano come sono.

Le impostazioni predefinite vengono salvate con le tue impostazioni, non nel progetto, e si trasferiscono con **Trasferisci impostazioni**.
