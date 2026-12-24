---
sidebar_position: 4
title: Testo e codici
description: Scrivi testo con qualsiasi font, mettilo su un percorso, usa testo variabile e numeri di serie e crea codici QR e codici a barre.
---

# Testo e codici

## Scrivere testo

Scegli lo strumento **Testo** (Ctrl+T) e fai clic sull’area di lavoro per iniziare a scrivere. Se invece di fare clic trascini un riquadro, ottieni una casella di testo con a capo automatico. Fai clic su un testo esistente per modificarlo.

La **barra del testo** sotto la barra delle modifiche numeriche contiene tutte le opzioni del testo: font, altezza, grassetto, corsivo, maiuscolo, spaziatura tra lettere e righe, allineamento, larghezza e altezza massime, unione, testo su percorso e testo variabile.

| Opzione | Effetto |
|---|---|
| **Unisci** | Fonde le lettere sovrapposte in un unico contorno, per font corsivi o spaziatura stretta. |
| **Linea centrale** | Disegna ogni lettera lungo il centro dei suoi tratti, così qualsiasi font funziona come un font a linea singola (vedi sotto). |
| **Ispessisci contorno** | Ispessisce i contorni del testo selezionato, che rimane modificabile. Inserisci il valore per bordo in millimetri o in percentuale della dimensione del carattere. Puoi usarlo anche con il grassetto; imposta `0` per disattivarlo. Il cambio di unità converte ogni testo selezionato con la sua dimensione, così la geometria resta invariata. |
| **A capo** / **Larghezza massima** | Manda a capo alle parole alla larghezza della casella; la casella cresce verso il basso. Trascinando le maniglie laterali il testo si ridistribuisce. |
| **Altezza max.** | Riduce in modo uniforme un blocco che diventa troppo alto. |
| **Riduci** | Rimpicciolisce un testo troppo largo invece di comprimerlo. |
| **Da destra a sinistra** | Scrive testo ebraico o arabo da destra a sinistra (al meglio). |

Il testo resta modificabile. **Converti in percorso** (Ctrl+Maiusc+C) lo trasforma nei contorni reali del font, per esempio prima di modificarne i nodi.

## Font

Si possono usare tutti i font installati sul computer. **File → Font …** (o **Altri font …** in fondo all’elenco dei font) apre il gestore dei font:

- Cerca tra tutti i Google Fonts con anteprima dal vivo del tuo testo di esempio, filtra per tipo e ordina per popolarità o nome.
- **Installa** scarica il font in KizamuBeam, così funziona offline e senza installarlo nel sistema. **Usa** lo applica al testo selezionato.
- Allo stesso modo importi i tuoi file TTF o OTF.
- Con la stella un font diventa preferito; i preferiti compaiono in cima all’elenco.

Se un progetto usa un font che manca su questo computer, KizamuBeam propone di scaricarlo da Google Fonts (o lo fa da solo, se **Modifica → Impostazioni → Estensioni e font → All'apertura scarica automaticamente da Google Fonts i font mancanti** è attivo). Finché il font non c'è, il testo viene disegnato con Roboto e KizamuBeam lo segnala: un avviso nella barra del testo (un clic apre il gestore dei font), un segno nella finestra Oggetti e una voce nella verifica del progetto. I testi che non vengono lavorati restano silenziosi.

Nella versione browser, i browser basati su Chromium possono usare i font installati sul computer dopo un permesso una tantum; altrimenti, convertendo il testo in percorsi si usa Roboto.

Font e dimensione predefiniti per i nuovi testi si impostano in **Modifica → Impostazioni → Aspetto → Strumento testo**.

## Font a linea singola

I font normali sono contorni: su un livello linea il laser percorre il bordo di ogni lettera, un livello di riempimento la riempie. I **font a linea singola** disegnano invece ogni tratto come una linea aperta, quindi ogni tratto viene inciso una sola volta. Sono pensati per incisioni fini con un livello linea, per la marcatura e per penne e coltelli trascinati.

KizamuBeam ne include dodici, in ogni elenco dei font sotto **Font a linea singola** (anche nella versione browser, senza installare nulla): Relief SingleLine, Hershey Sans, Hershey Serif, Hershey Script, Hershey Gothic English, EMS Readability, EMS Nixish, EMS Tech, EMS Allure, EMS Felix, EMS Elfin ed EMS Osmotron. Contengono i caratteri Latin-1, comprese dieresi, ß ed €.

- Metti il testo su un livello **Linea**. Su un livello di riempimento non verrebbe inciso nulla; il controllo del progetto lo segnala.
- **Grassetto** sceglie il taglio più marcato dove la famiglia ne ha uno (Hershey Sans, Serif e Script); **Corsivo** sceglie il taglio corsivo (Hershey Serif, EMS Readability, EMS Nixish) oppure inclina le lettere.
- **Ispessisci contorno** trasforma le linee in contorni chiusi larghi il doppio dell’ispessimento, con estremità arrotondate, per esempio per riempirli.
- **Unisci** non ha effetto e l’esportazione PDF scrive questi testi come tracciati.

**Qualsiasi font come font a linea singola:** attiva **Linea centrale** nella barra del testo. Ogni lettera del testo selezionato viene allora disegnata lungo il centro dei suoi tratti, come con un font a linea singola, e resta modificabile. Funziona meglio con font senza grazie di peso normale; le grazie diventano brevi monconi e i punti di i, ä o del punto fermo diventano piccoli anelli. La prima volta ogni lettera richiede un attimo, poi è immediato.

I font si possono usare liberamente, anche per lavori laser venduti (SIL Open Font License; i font Hershey con una propria licenza libera). **File → Font …** mostra le loro licenze.

## Testo su un percorso

Seleziona un testo e una forma, poi scegli **Strumenti → Funzioni testo → Applica percorso al testo** (o **Sul percorso** nella barra del testo). Il testo segue la linea, la curva, il rettangolo, l’ellisse o il poligono. Nella barra del testo imposti lo scostamento lungo la curva, la distanza dalla curva e il lato su cui sta il testo.

Testo e forma restano collegati: se modifichi o sposti la forma, il testo la segue. Anche la forma viene lavorata, a meno che non si trovi su un livello strumento (T1/T2) o sia nascosta. **Strumenti → Funzioni testo → Rimuovi percorso dal testo** li separa di nuovo.

## Testo variabile e numeri di serie

Il testo variabile compila dei segnaposto quando viene creato il lavoro, per numeri di serie, date o nomi da un elenco. Attiva **Variabile** nella barra del testo e usa questi segnaposto:

| Segnaposto | Diventa |
|---|---|
| `%#` | Numero di serie; `%4#` con zeri iniziali (`0042`) |
| `%d.%m.%Y`, `%H:%M` … | Data e ora |
| `%0`, `%1` … o `%{Intestazione}` | Colonna di un file CSV (separato da virgola, punto e virgola o tabulazione) |

La finestra **Testo variabile** (**Strumenti → Funzioni testo → Testo variabile …**) imposta il numero corrente, inizio, fine, passo e se avanza automaticamente dopo ogni lavoro o file G-code salvato. Il numero è anche la riga del file CSV. Ogni oggetto può avere un proprio scostamento, così una pagina può contenere più numeri consecutivi.

**Consolida testo variabile** trasforma il contenuto attuale in testo fisso.

Per un’intera serie di pagine da una tabella vedi [Modelli e libreria](templates-library.md#series-from-a-table).

## Codici QR

Apri **Codice QR** nella Casella degli strumenti (o cercalo lì). Un doppio clic su un codice QR esistente lo modifica. Un codice QR può contenere:

- testo o un indirizzo web,
- i dati di accesso a una rete Wi-Fi,
- un biglietto da visita (vCard).

Scegli la correzione degli errori (L, M, Q, H) e la dimensione in mm. **Immagine negativa** lavora lo sfondo inclusa la zona di rispetto, per materiali scuri. I moduli vengono fusi in contorni chiusi, quindi metti il codice su un livello **Riempimento** per inciderlo. Un doppio clic su un codice QR lo modifica.

## Codici a barre

**Casella degli strumenti → Testo e dati → Codice a barre** crea codici Code 128, EAN-13, EAN-8, UPC-A, Code 39 e ITF, con cifra di controllo dove il formato la prevede. Imposta larghezza e altezza delle barre, mostra il testo leggibile sotto le barre e riduci la larghezza delle barre per compensare la larghezza del raggio. **Immagine negativa** lavora gli spazi invece delle barre. La finestra avvisa quando le barre diventano troppo sottili per il laser.

Anche codici QR e codici a barre accettano testo variabile e parametri del progetto, per esempio un numero di serie come Code 128.
