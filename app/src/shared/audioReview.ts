export type AudioReviewItem={index:number;startMs:number;endMs:number;text:string;alternative?:string;reasons:string[]}
export type AudioReview={exists:boolean;items:AudioReviewItem[];total:number;complete:boolean;engine?:'nano'|'whisper';speakerCount?:number|null;speakersAvailable?:boolean;previous?:boolean;alternative?:boolean}
export type RecordingFinalState={state:'pending'|'running'|'failed';message:string;speakerCount?:number}
export type FileSpeechSettings={fileEngine:'nano'|'whisper';previewReady:boolean;selected:string;models:{id:string;name:string;bytes:number}[]}
