---
sidebar_position: 8
title: Lavoro multistrato
description: Sovrapporre le tue forme in un pezzo a strati, come una shadowbox o un rilievo, e vederlo in 3D.
---

# Lavoro multistrato

Il **Lavoro multistrato** (**Casella degli strumenti → Modelli 3D a incastro**) trasforma forme disegnate da te in un pezzo sovrapposto: una shadowbox, un paesaggio a strati, un rilievo o un’insegna su più piani. A differenza del [modello a strati](models-3d.md), gli strati vengono dal tuo disegno, non da un file 3D.

## Crearlo

1. Disegna ogni strato come forma chiusa o gruppo (per esempio cornice, montagne, alberi, cielo).
2. Seleziona tutto e scegli **Lavoro multistrato** nella Casella degli strumenti.
3. La finestra elenca le forme selezionate dal basso verso l’alto. Dai a ogni pannello un **Nome piastra** e uno **Spessore**, e spostalo con **Sposta su di un livello** / **Sposta giù di un livello**.
4. **Crea**.

Le forme restano modificabili. La [vista 3D](../features/construction-3d.md#3d-view) le mostra impilate a filo, con le incisioni e l’[aspetto del materiale](../features/construction-3d.md#material-look) del loro livello, così puoi giudicare bene l’effetto di profondità prima di tagliare.

Per cambiare in seguito ordine o spessori, seleziona i pannelli e avvia di nuovo **Lavoro multistrato**.

## Aggiungere e rimuovere pannelli

Sotto l’elenco dei pannelli, la finestra propone tutte le altre forme chiuse e i gruppi che non appartengono ancora a un lavoro multistrato. Scegline uno e fai clic su **+ Aggiungi piastra**: va in cima alla pila. Con più pagine l’elenco è raggruppato per pagina, a partire da quella attuale, e le dimensioni seguono l’unità visualizzata (mm o pollici).

Con **×** accanto a un pannello lo togli dal lavoro. La forma resta nel progetto e ricompare nell’elenco, quindi puoi aggiungerla di nuovo prima di applicare. L’ultimo pannello non si può rimuovere.

Questo aiuta anche dopo una modifica: se separi un pannello e lo raggruppi di nuovo, diventa un nuovo oggetto ed esce dal lavoro. Seleziona un pannello del lavoro insieme alla forma raggruppata e avvia **Lavoro multistrato**: la finestra apre il lavoro esistente con la forma già selezionata nell’elenco.

Le modifiche valgono solo con **Applica**; **Annulla** le scarta.

## Consigli

- Dai a ogni pannello un proprio livello colore quando i pannelli sono di materiali o colori diversi, così la vista 3D li mostra correttamente.
- Mantieni una cornice esterna comune su ogni pannello, così la pila resta a filo quando la incolli.
- Pannelli sottili (da 1 a 3 mm) danno un rilievo fine; meglio più pannelli che pannelli più spessi.
