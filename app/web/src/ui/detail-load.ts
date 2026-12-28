// Fetch and render the detail panel for one area (election results, a difference, or a measure).

import { fetchDetail, fetchMeasureDetail } from "../api";
import type { Dataset, MeasureSelection } from "../measures/model";
import { renderMeasureDetail } from "../measures/ui";
import type { DeltaView } from "../metrics";
import type { Selection } from "../state";
import type { Detail, DetailChoice, Geography, TurnoutDetail } from "../types";
import { renderDeltaDetail, renderDetail, renderDetailError } from "./panel";
import { revealDetail } from "./phone";
import { dossierButton } from "../ui/export";
import { el } from "./dom";

/** What the panel is showing detail for: a results selection (with the second issue when mapping a
 * difference), or a property or census selection. */
export type DetailTarget =
  | { kind: "results"; sel: Selection; delta: DeltaView | null }
  | { kind: "measure"; dataset: Dataset; msel: MeasureSelection };

export async function loadDetail(panel: HTMLElement, target: DetailTarget, featureId: string, close: () => void): Promise<void> {
  try {
    if (target.kind === "measure") {
      const { dataset, msel } = target;
      try {
        renderMeasureDetail(panel, await fetchMeasureDetail(dataset, msel.geography, featureId), close);
      } catch (err) {
        console.error(`${dataset} detail failed`, err);
        renderDetailError(panel, dataset === "census" ? "No census estimates for this area." : "No residential parcels in this area.");
      }
    } else if (target.delta) {
      const { election, contest, geography } = target.sel;
      const both = await Promise.all([contest, target.delta.other.contest_id].map((c) => fetchDetail(election, c, geography, featureId)));
      renderDeltaDetail(panel, both as [Detail, Detail], target.delta.names, close);
    } else {
      const { election, contest, geography } = target.sel;
      renderDetail(panel, await fetchDetail(election, contest, geography, featureId), close);
    }
    //addition of clickable line of text to trigger dossier download 12/26 GB
    panel.appendChild(
      el("p", { class: "links" }, dossier(target.kind == "measure" ? target.msel.geography : target.sel.geography, featureId))
    )
  } catch (err) {
    console.error("detail failed", err);
    renderDetailError(panel, "Could not load details for this area.");
  }
  revealDetail(panel);
}

function dossier(geography: Geography, featureId: string): HTMLButtonElement {
  //element getter function modeled after app usage 12/26 GB
  return dossierButton(geography, featureId,getDossier);
}

// !! HARD CODE CONFIG HERE !! 
//format for 'hard-coding' contests to be presented in dossier text 12/26 GB
//to add a contest immitate below pattern by adding ["election-as-db-formats","contest-as-db-formats-watch-for-special-characters"]
type ElectionContest = [string, string]
let electionContests: ElectionContest[] = [
  ["franklin-2026-11-03-general","franklin-2026-11-03-general:np:8-proposed-charter-amendment-by-petition-city-of-columbus"],
]

async function getDossier(geography: Geography, featureId: string): Promise<void> {
  //data getting and text aggregating function to create input for download - called by dossierButton 12/26 GB
  //donload modeled after measureOnlyButton
  let toPrint: String[] = []
  const censusFlag: Dataset = "census"
  const propertyFlag: Dataset = "property"

  let details: Detail[] = [] 
  let turnoutDetails: TurnoutDetail[] = []

  try{
    const censusData = await fetchMeasureDetail(censusFlag, geography, featureId)
    toPrint.push("Census Data")
    for(var metric of censusData.metrics){
      var text: string = metric.label
      var gap: string = metric.label.includes("household income") ? ": $" : ": "
      text += gap + formatForDossier(metric.value, metric.moe)
      toPrint.push(text)
    }
  }
  catch{
    toPrint.push("Problem getting Census Data.")
  }
  
  try{
    const propertyData = await fetchMeasureDetail(propertyFlag, geography, featureId)
    toPrint.push("Property Data")
    for(var metric of propertyData.metrics){
      var text: string = metric.label
      var gap: string = (metric.label.includes("household income") || metric.label.includes("value")) ? ": $" : ": "
      text += gap + formatForDossier(metric.value, metric.moe)
      toPrint.push(text)
    }
  }
  catch{
    toPrint.push("Problem getting Property Data")
  }

  for (var electionContest of electionContests){
    try{
      var electionData: Detail | TurnoutDetail = await fetchDetail(electionContest[0], electionContest[1], geography, featureId)
      if ("parties" in electionData){
        turnoutDetails.push(electionData)
      } 
      else{
        details.push(electionData)
      }
      toPrint.push("Election Data")
      }
      catch{
        toPrint.push("Problem getting " + electionContest[1] + " Data")
      }   
  }

  for(var detail of details){
    var text: string = detail.contest
    if (detail.on_ballot){
      toPrint.push(text)
      for(var c of detail.choices){
        if (c.counts){
          var subText: string = formatChoiceForDossier(c)
          toPrint.push(subText)
        }
      }
    }
    else{
      text += " not on ballot."
      toPrint.push(text)
    }
  }
  var printReady: string = toPrint.join("\n");

  const url = URL.createObjectURL(new Blob(["﻿", printReady], { type: "text/plain;charset=utf-8" }));
  const a = el("a", { href: url, download: txtFilename(featureId) });
  a.click();
  a.remove();
  setTimeout(() => { URL.revokeObjectURL(url); }, 0);
}

function formatForDossier(number: number | null, margin_of_error: number | null | undefined): string{
  //helper for getDossier 12/26 GB
  var convertedNumber: string
  if (number != null){
    if (number < 1){
      number*=100
      convertedNumber = String(number.toFixed(2))
      convertedNumber += "%"
    } else
      convertedNumber = String(number.toFixed(1))
  }else
    convertedNumber = "-"

  if(margin_of_error){
    convertedNumber += " +/- "
    if (margin_of_error < 1){
      var moe_percent: number = margin_of_error * 100
      convertedNumber += String(moe_percent.toFixed(2)) + "%"
    } else
      convertedNumber += String(margin_of_error.toFixed(1))
  }

  return convertedNumber
}

function formatChoiceForDossier(c: DetailChoice): string {
  //helper for getDossier 12/26 GB
  var name = c.name
  var votes = formatForDossier(c.votes,null)
  var share = formatForDossier(c.share,null)

  return name + " " + votes + " / " + share
}

export function txtFilename(id: string): string {
  //helper for getDossier 12/26 GB
  const tag: string = "dossier"
  const slug = id.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 70)+"-"+tag;
  return `${slug || tag}.txt`;
}