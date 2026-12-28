/**
 * Tira as barras do fim de um endereço.
 *
 * Laço em vez de `/\/+$/`: a expressão recomeça em cada barra e fica quadrática quando
 * elas não estão no fim (`////…a`). Com 200 mil, o processo parava 16 s.
 */
export function semBarraFinal(texto: string): string {
  let fim = texto.length;
  while (fim > 0 && texto[fim - 1] === "/") fim--;
  return texto.slice(0, fim);
}
