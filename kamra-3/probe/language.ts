// Use Kamra's actual translator with the chosen local dictionary, isolated from browser settings.
import zh from 'test-language'
export const getLang=()=>__LANG__
export const dictionaryFor=(language:string)=>language==='zh-CN'?zh:{}
export const LANGS=[]
export const offeredLangs=()=>LANGS
