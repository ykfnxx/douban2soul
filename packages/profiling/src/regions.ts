const regions: Record<string, string[]> = {
  greater_china: ["中国大陆", "中国香港", "中国台湾", "中国澳门", "中国", "香港", "台湾", "澳门"],
  east_asia: ["日本", "韩国", "朝鲜", "蒙古"],
  southeast_asia: ["泰国", "马来西亚", "新加坡", "菲律宾", "印度尼西亚", "越南"],
  south_asia: ["印度", "巴基斯坦", "孟加拉国"],
  north_america: ["美国", "加拿大"],
  western_europe: ["英国", "法国", "德国", "西德", "意大利", "西班牙", "荷兰", "比利时", "瑞士", "奥地利", "爱尔兰", "葡萄牙"],
  northern_europe: ["瑞典", "丹麦", "挪威", "芬兰", "冰岛"],
  eastern_europe: ["俄罗斯", "波兰", "捷克", "捷克斯洛伐克", "匈牙利", "罗马尼亚", "苏联", "希腊", "东德"],
  oceania: ["澳大利亚", "新西兰"],
  latin_america: ["巴西", "墨西哥", "阿根廷", "哥伦比亚", "智利"],
  middle_east: ["土耳其", "伊朗", "以色列"],
  africa: ["南非", "埃及", "尼日利亚"],
};
const byCountry = new Map(Object.entries(regions).flatMap(([region, countries]) =>
  countries.map(country => [country, region] as const)));

export function regionLabels(countries: string[]): string[] {
  return countries.flatMap(c => byCountry.get(c) ?? []);
}
