export function tool(config) {
  return config
}

const schemaItem = () => {
  const self = {
    int: () => self,
    positive: () => self,
    optional: () => self,
    describe: () => self,
  }
  return self
}

tool.schema = {
  string: () => schemaItem(),
  number: () => schemaItem(),
  enum: () => schemaItem(),
}
