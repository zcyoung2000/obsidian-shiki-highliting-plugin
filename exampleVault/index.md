---
test: hello
---

TypeScript code parsiNOM

```ts
export class Parser<const SType extends STypeBase> {
	public p: ParseFunction<SType>;

	constructor(p: ParseFunction<SType>) {
		this.p = p;
	}

	/**
	 * Parses a string, returning a result object.
	 *
	 * @param str
	 */
	tryParse(str: string): ParseResult<SType> {
		return this.p(new ParserContext(str, { index: 0, line: 1, column: 1 }));
	}

	/**
	 * Parses a string, throwing a {@link ParsingError} on failure.
	 *
	 * @param str
	 */
	parse(str: string): SType {
		const result: ParseResult<SType> = this.tryParse(str);
		if (result.success) {
			return result.value;
		} else {
			throw new ParsingError(str, result);
		}
	}
}
```

CSS code

```css
input:is([data-task="式"], [data-task="式"] > *):checked::after {
    content: "式";
    color: transparent;
    font-weight: 600;
    text-align: center;
    -webkit-mask-image: linear-gradient(black, white);
    -webkit-mask-size: 100%;
    -webkit-mask-clip: text;
}
input:is([data-task="字"], [data-task="字"] > *):checked::after {
    content: "字";
    color: transparent;
    font-weight: 600;
    text-align: center;
    -webkit-mask-image: linear-gradient(black, white);
    -webkit-mask-size: 100%;
    -webkit-mask-clip: text;
}
```

```css
input:is([data-task="式"], [data-task="式"] > *):checked::after {
    content: "式";
    color: transparent;
    font-weight: 600;
    text-align: center;
    -webkit-mask-image: linear-gradient(black, white);
    -webkit-mask-size: 100%;
    -webkit-mask-clip: text;
}
input:is([data-task="字"], [data-task="字"] > *):checked::after {
    content: "字";
    color: transparent;
    font-weight: 600;
    text-align: center;
    -webkit-mask-image: linear-gradient(black, white);
    -webkit-mask-size: 100%;
    -webkit-mask-clip: text;
}
```

Bash

```bash
echo "Hello"
```

```diff
+ added line syntax
- removed line syntax
  this is a regular line
```

> [!NOTE]
> ```diff
> + added line syntax
> - removed line syntax
>   this is a regular line
> ```

Inline code

`{jsx} <button role="button" />`

```custom-odin
package main

import "core:fmt"

main :: proc() {
	program := "+ + * 😃 - /"
	accumulator := 0

	for token in program {
		switch token {
		case '+': accumulator += 1
		case '-': accumulator -= 1
		case '*': accumulator *= 2
		case '/': accumulator /= 2
		case '😃': accumulator *= accumulator
		case: // Ignore everything else
		}
	}

	fmt.printf("The program \"%s\" calculates the value %d\n",
	           program, accumulator)
}
```

```cpp
#include <foo>
#include <iostream>


int main() {
    std::cout << "Hello World!";
    return 0;
}
```

```SQL
SELECT
  department,
  MAX(salary) AS maximum_salary
FROM employees
GROUP BY department;
```
