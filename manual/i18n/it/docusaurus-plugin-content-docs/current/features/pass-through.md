---
sidebar_position: 15.5
title: Modalità passante
description: Incidere a sezioni pezzi più lunghi dell'area di lavoro, facendo avanzare il materiale attraverso l'apertura passante.
---

# Modalità passante

La modalità passante incide un pezzo più lungo dell'area di lavoro, ad esempio un'insegna di 500 × 1200 mm su un laser da 600 × 400 mm. La macchina deve avere un'apertura passante (una fessura davanti e dietro) o un altro modo per alimentare il materiale. Si avvia da **Casella degli strumenti → Laser e calibrazione → Modalità passante**.

Il disegno viene diviso in sezioni lungo la direzione di avanzamento. Ogni sezione viene incisa nello stesso punto del piano; tra una e l'altra fai avanzare il materiale di esattamente una lunghezza di sezione.

## Preparazione

1. Disegna o importa l'intero disegno a grandezza reale. Può andare ben oltre il piano.
2. Posiziona l'**inizio** del disegno dove il materiale inizia sul piano, ad esempio contro il bordo posteriore.
3. Nella finestra scegli l'**ordine** delle sezioni (dall'alto verso il basso, dal basso verso l'alto, da sinistra a destra o da destra a sinistra) e la **lunghezza della sezione**. **Massima** usa tutto dall'inizio del disegno alla fine dell'area di lavoro.
4. La finestra mostra quante sezioni ci sono, un piccolo schizzo e tutto ciò che non entra.

La modalità passante richiede **coordinate assolute** (la finestra offre di passarci) e non funziona con l'asse rotante.

## Incisione

Ogni sezione ha i propri pulsanti **Frame** (rettangolo e contorno) e **Avvia**. Finita una sezione, fai avanzare il materiale della lunghezza della sezione nella direzione indicata e riappoggialo dritto alla guida. Poi avvia la sezione successiva.

Linee e riempimenti vengono divisi esattamente ai confini delle sezioni: ogni tratto di linea e ogni riga di scansione viene inciso in una sola sezione, niente due volte e niente manca.

## Croci di registro

A mano raramente si spinge con precisione. Con le **croci di registro** attive, KizamuBeam incide due piccole croci accanto al disegno, poco prima del bordo posteriore di ogni sezione. Scegli per loro un livello a linee con poca potenza, così segnano soltanto il materiale.

Prima della sezione successiva la finestra mostra dove dovrebbero trovarsi le croci dopo l'avanzamento. Per ogni croce accendi il punto laser a bassa potenza, porta la testa al centro della croce con i pulsanti di spostamento e premi **Applica**. Con una fotocamera calibrata puoi invece premere **Fotocamera** e fare clic sul centro della croce nell'immagine ingrandita. KizamuBeam corregge poi spostamento e rotazione della sezione successiva. Con una sola croce misurata corregge solo lo spostamento.

Le croci richiedono un po' di spazio sul piano prima dell'inizio del disegno (dopo l'avanzamento si trovano lì) e accanto al disegno, trasversalmente all'avanzamento. Se accanto al disegno non c'è spazio, la finestra avvisa che le croci cadrebbero nel motivo.

:::caution
Il punto laser accende il laser da fermo. Indossa occhiali di protezione e non guardare nel raggio.
:::
