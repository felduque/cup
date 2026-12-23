declare module "ipaddr.js" {
  export interface IPv4 {
    kind(): "ipv4";
    range(): string;
    toString(): string;
  }

  export interface IPv6 {
    kind(): "ipv6";
    range(): string;
    toString(): string;
    isIPv4MappedAddress(): boolean;
    toIPv4Address(): IPv4;
  }

  export type Address = IPv4 | IPv6;

  export function parse(address: string): Address;
  export function isValid(address: string): boolean;

  const ipaddr: {
    parse: typeof parse;
    isValid: typeof isValid;
  };

  export default ipaddr;
}
