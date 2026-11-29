export type AudioReviewItem={index:number;startMs:number;endMs:number;text:string;alternative?:string;reasons:string[]}
export type AudioReview={exists:boolean;items:AudioReviewItem[];total:number;complete:boolean}
