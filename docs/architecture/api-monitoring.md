# API assertions

Use a property path as a sequence of object keys and zero-based array indexes.
For example, `{"path":["items",0,"price"],"op":"gt","value":0}` requires a
positive numeric price. An empty path selects the root. The reader permits
32 checks and 12 components per path. There are no scripts or expressions.

`exists` includes null, `absent` accepts only missing paths, and `nonNull`
requires a present non-null value. All other comparisons fail on missing
values, including `ne`. `eq`, `ne` and `in` do not coerce strings to numbers.
Use `type` for structural checks and `length` for exact array lengths.

The validator reports `API_RESPONSE` for invalid JSON or UTF-8 and
`API_CONTRACT` for a valid document failing a rule. It does not return body
samples, values or parser messages. HEAD cannot include body assertions.
POST is deferred until controlled staging can be verified.
